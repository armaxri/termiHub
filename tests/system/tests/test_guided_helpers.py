"""Unit tests for the real-host / real-hardware guided helpers (#919).

The guided-manual suites skip without an operator, so these pure helpers are
the part of them that runs on every PR (normal, non-integration lane).
"""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from termihub_harness import skip_guard
from termihub_harness.artifacts import ARTIFACT_ROOT_ENV

from termihub_harness.guided import (
    PODMAN_MACHINE_SMOKE_TEST,
    REAL_AGENT_AUTH_ENV,
    REAL_AGENT_HOST_ENV,
    REAL_AGENT_KEY_ENV,
    SERIAL_USB_IDENTITY_TEST,
    AgentAuth,
    HostSpec,
    agent_auth_from_env,
    host_from_env,
    is_termihub_app_name,
    missing_env_reason,
    other_termihub_pids,
    parse_host_spec,
    podman_machine_smoke_command,
    podman_machine_smoke_problem,
    running_other_termihub_pids,
    running_podman_machines,
    SERIAL_LOOPBACK_LINES_ENV,
    serial_input_lines_problem,
    serial_loopback_lines,
    serial_ports_with_usb_identity,
    serial_usb_identity_command,
    serial_usb_identity_problem,
)


class TestParseHostSpec:
    def test_user_and_host_default_to_port_22(self):
        assert parse_host_spec("pi@raspberrypi.local") == HostSpec("pi", "raspberrypi.local", 22)

    def test_explicit_port(self):
        assert parse_host_spec("me@winbox:2222") == HostSpec("me", "winbox", 2222)

    def test_bracketed_ipv6_with_port(self):
        spec = parse_host_spec("me@[fe80::1]:22")
        assert spec == HostSpec("me", "fe80::1", 22)
        assert str(spec) == "me@[fe80::1]:22"

    def test_domain_user_is_kept(self):
        assert parse_host_spec("CORP\\alice@rdp.corp").user == "CORP\\alice"

    def test_surrounding_whitespace_is_ignored(self):
        assert parse_host_spec("  me@host:22\n") == HostSpec("me", "host", 22)

    @pytest.mark.parametrize("bad", ["host", "@host", "me@", "me@host:", "me@host:abc", ""])
    def test_malformed_spec_names_the_expected_shape(self, bad):
        with pytest.raises(ValueError, match="user@host"):
            parse_host_spec(bad)

    @pytest.mark.parametrize("port", ["0", "65536"])
    def test_port_out_of_range_is_rejected(self, port):
        with pytest.raises(ValueError, match="1..65535"):
            parse_host_spec(f"me@host:{port}")


class TestHostFromEnv:
    def test_unset_or_blank_is_none(self):
        assert host_from_env(REAL_AGENT_HOST_ENV, environ={}) is None
        assert host_from_env(REAL_AGENT_HOST_ENV, environ={REAL_AGENT_HOST_ENV: "  "}) is None

    def test_set_value_is_parsed(self):
        env = {REAL_AGENT_HOST_ENV: "pi@10.0.0.5:22"}
        assert host_from_env(REAL_AGENT_HOST_ENV, environ=env) == HostSpec("pi", "10.0.0.5")

    def test_default_port_applies_when_spec_has_none(self):
        env = {REAL_AGENT_HOST_ENV: "me@winhost"}
        spec = host_from_env(REAL_AGENT_HOST_ENV, environ=env, default_port=3389)
        assert spec == HostSpec("me", "winhost", 3389)

    def test_skip_reason_names_variable_and_example(self):
        reason = missing_env_reason("X_HOST", "me@h:22", "a real host")
        assert "X_HOST=me@h:22" in reason and "a real host" in reason


class TestAgentAuthFromEnv:
    """#7377: the real-host agent walk picks password or key auth from the env."""

    HOME = os.path.join("/home", "op")

    def _auth(self, environ, files=()):
        present = set(files)
        return agent_auth_from_env(environ=environ, home=self.HOME, exists=present.__contains__)

    def _ssh(self, name):
        return os.path.join(self.HOME, ".ssh", name)

    def test_unset_defaults_to_password(self):
        assert self._auth({}) == AgentAuth("password")

    def test_blank_values_default_to_password(self):
        assert self._auth({REAL_AGENT_AUTH_ENV: " ", REAL_AGENT_KEY_ENV: ""}).method == "password"

    def test_key_path_alone_selects_key_auth(self):
        key = "/keys/pi_ed25519"
        assert self._auth({REAL_AGENT_KEY_ENV: key}, [key]) == AgentAuth("key", key)

    def test_key_path_tilde_expands_to_home(self):
        key = self._ssh("pi")
        auth = self._auth({REAL_AGENT_KEY_ENV: "~/.ssh/pi"}, [key])
        assert auth == AgentAuth("key", key)

    def test_auth_key_with_explicit_key(self):
        key = "/keys/pi"
        environ = {REAL_AGENT_AUTH_ENV: "KEY", REAL_AGENT_KEY_ENV: key}
        assert self._auth(environ, [key]) == AgentAuth("key", key)

    def test_auth_key_picks_the_first_default_key_that_exists(self):
        files = [self._ssh("id_ecdsa"), self._ssh("id_rsa")]
        auth = self._auth({REAL_AGENT_AUTH_ENV: "key"}, files)
        assert auth == AgentAuth("key", self._ssh("id_ecdsa"))

    def test_auth_key_prefers_ed25519(self):
        files = [self._ssh("id_rsa"), self._ssh("id_ed25519")]
        assert self._auth({REAL_AGENT_AUTH_ENV: "key"}, files).key_path == self._ssh("id_ed25519")

    def test_auth_key_without_any_key_says_what_to_set(self):
        with pytest.raises(ValueError, match=REAL_AGENT_KEY_ENV):
            self._auth({REAL_AGENT_AUTH_ENV: "key"})

    def test_missing_key_file_fails_fast(self):
        with pytest.raises(ValueError, match="names no file"):
            self._auth({REAL_AGENT_KEY_ENV: "/keys/typo"})

    def test_explicit_password_wins_over_a_key(self):
        environ = {REAL_AGENT_AUTH_ENV: "password", REAL_AGENT_KEY_ENV: "/keys/pi"}
        assert self._auth(environ, ["/keys/pi"]) == AgentAuth("password")

    def test_unknown_method_is_rejected(self):
        with pytest.raises(ValueError, match="'password' or 'key'"):
            self._auth({REAL_AGENT_AUTH_ENV: "agent"})

    def test_str_names_the_method_and_key(self):
        assert str(AgentAuth()) == "password"
        assert str(AgentAuth("key", "/keys/pi")) == "key /keys/pi"


class TestOtherTermihubInstances:
    @pytest.mark.parametrize(
        "name", ["termiHub", "termihub", "termiHub.exe", "/Applications/termiHub.app/termiHub"]
    )
    def test_app_names_match(self, name):
        assert is_termihub_app_name(name)

    @pytest.mark.parametrize(
        "name",
        ["termihub-agent", "termihub-agent.exe", "termihub-rdp-sidecar", "zsh", "", "Terminal"],
    )
    def test_helpers_and_other_programs_do_not_match(self, name):
        assert not is_termihub_app_name(name)

    def test_own_instance_is_excluded(self):
        rows = [(10, "termiHub"), (11, "termiHub"), (12, "termihub-agent"), (13, "zsh")]
        assert other_termihub_pids(rows, own_pids=[11]) == [10]

    def test_no_other_instance(self):
        assert other_termihub_pids([(11, "termiHub")], own_pids=[11]) == []

    def test_live_process_table_read_is_safe(self):
        # Reads only; the current interpreter is never a termiHub app.
        import os

        assert os.getpid() not in running_other_termihub_pids([os.getpid()])


class TestPodmanMachineSmoke:
    """MT-RUST-01 (#5415): the guided walk's machine probe and output grade."""

    def test_command_runs_the_one_ignored_test_exactly(self):
        cmd = podman_machine_smoke_command()
        assert cmd[:6] == ["cargo", "test", "-p", "termihub-core", "--features", "docker"]
        after = cmd[cmd.index("--") + 1 :]
        assert {"--ignored", "--exact"} <= set(after)
        assert after[-1] == PODMAN_MACHINE_SMOKE_TEST

    def test_command_matches_the_ignored_test_and_the_docs(self):
        from pathlib import Path

        root = Path(__file__).resolve().parents[3]
        module, _, name = PODMAN_MACHINE_SMOKE_TEST.rpartition("::")
        assert module == "backends::docker::tests"
        source = (root / "crates/core/src/backends/docker/mod.rs").read_text(encoding="utf-8")
        assert f"async fn {name}()" in source
        assert "manual: MT-RUST-01" in source
        docs = (root / "docs/testing/rust.md").read_text(encoding="utf-8")
        assert " ".join(podman_machine_smoke_command()) in docs

    def test_running_machines_are_listed(self):
        out = (
            '[{"Name": "podman-machine-default*", "Running": true},'
            ' {"Name": "spare", "Running": false}]'
        )
        assert running_podman_machines(out) == ["podman-machine-default*"]

    @pytest.mark.parametrize("out", ["", "  \n", "[]", "{}", '[{"Name": "m", "Running": false}]'])
    def test_no_running_machine(self, out):
        assert running_podman_machines(out) == []

    def test_non_json_output_fails_loudly(self):
        with pytest.raises(ValueError, match="no JSON"):
            running_podman_machines("NAME  VM TYPE  CREATED")

    def test_passing_output_is_graded_ok(self):
        out = (
            "running 1 test\n"
            "runtime=Podman -> resolved socket "
            "unix:///Users/me/.local/share/containers/podman/machine/"
            "podman-machine-default-api.sock\n"
            "runtime=Podman -> podman=true server=Some(\"5.2.0\")\n"
            "test backends::docker::tests::connect_to_runtime_reaches_macos_podman_machine ... ok\n"
            "\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured\n"
        )
        assert podman_machine_smoke_problem(out) is None

    def test_zero_tests_run_is_not_a_pass(self):
        out = "resolved socket unix:///x-api.sock\ntest result: ok. 0 passed; 0 failed\n"
        assert "1 passed" in podman_machine_smoke_problem(out)

    def test_failure_is_not_a_pass(self):
        out = "test result: FAILED. 0 passed; 1 failed\n"
        assert "1 passed" in podman_machine_smoke_problem(out)

    def test_a_socket_other_than_the_machine_api_socket_is_not_a_pass(self):
        out = (
            "runtime=Podman -> resolved socket unix:///run/podman/podman.sock\n"
            "test result: ok. 1 passed; 0 failed\n"
        )
        assert "-api.sock" in podman_machine_smoke_problem(out)


class TestSerialUsbIdentity:
    """MT-RUST-02 (#5415): the guided walk's command and output grade."""

    def test_command_runs_the_one_ignored_test_exactly(self):
        cmd = serial_usb_identity_command()
        assert cmd[:6] == ["cargo", "test", "-p", "termihub-core", "--features", "serial"]
        after = cmd[cmd.index("--") + 1 :]
        assert {"--ignored", "--exact"} <= set(after)
        assert after[-1] == SERIAL_USB_IDENTITY_TEST

    def test_command_matches_the_ignored_test_and_the_docs(self):
        from pathlib import Path

        root = Path(__file__).resolve().parents[3]
        module, _, name = SERIAL_USB_IDENTITY_TEST.rpartition("::")
        assert module == "session::serial_reconnect::tests"
        parent = (root / "crates/core/src/session/serial_reconnect.rs").read_text(encoding="utf-8")
        assert '#[path = "serial_reconnect_tests.rs"]' in parent
        source = (root / "crates/core/src/session/serial_reconnect_tests.rs").read_text(
            encoding="utf-8"
        )
        assert f"fn {name}()" in source
        assert "manual: MT-RUST-02" in source
        docs = (root / "docs/testing/rust.md").read_text(encoding="utf-8")
        assert " ".join(serial_usb_identity_command()) in docs

    _PASS = (
        "running 1 test\n"
        "/dev/cu.Bluetooth-Incoming-Port: no USB identity\n"
        "/dev/cu.usbserial-A10K: USB 0403:6001 (serial A10K)\n"
        "COM3: USB 10c4:ea60\n"
        "test session::serial_reconnect::tests::list_serial_ports_with_usb_identity ... ok\n"
        "\ntest result: ok. 1 passed; 0 failed; 0 ignored\n"
    )

    def test_ports_with_identity_are_listed(self):
        assert serial_ports_with_usb_identity(self._PASS) == ["/dev/cu.usbserial-A10K", "COM3"]

    def test_passing_output_is_graded_ok(self):
        assert serial_usb_identity_problem(self._PASS) is None

    def test_only_unidentified_ports_is_not_a_pass(self):
        out = "/dev/ttyS0: no USB identity\ntest result: ok. 1 passed; 0 failed\n"
        assert "USB identity" in serial_usb_identity_problem(out)

    def test_zero_tests_run_is_not_a_pass(self):
        out = "/dev/ttyUSB0: USB 0403:6001\ntest result: ok. 0 passed; 0 failed\n"
        assert "1 passed" in serial_usb_identity_problem(out)


class TestSerialLoopbackLines:
    """The opt-in and the check of a looped adapter's DSR / CTS (#6770)."""

    @pytest.mark.parametrize("value", ["1", "true", "YES", " on "])
    def test_truthy_values_opt_in(self, value):
        assert serial_loopback_lines(environ={SERIAL_LOOPBACK_LINES_ENV: value})

    @pytest.mark.parametrize("value", ["", "0", "false", "no"])
    def test_other_values_do_not(self, value):
        assert not serial_loopback_lines(environ={SERIAL_LOOPBACK_LINES_ENV: value})

    def test_unset_does_not(self):
        assert not serial_loopback_lines(environ={})

    def test_matching_lines_have_no_problem(self):
        inputs = {"dsr": False, "cts": True, "cd": False, "ri": False}
        assert serial_input_lines_problem(inputs, dtr=False, rts=True) is None

    def test_a_wrong_line_is_named(self):
        inputs = {"dsr": True, "cts": True, "cd": False, "ri": False}
        problem = serial_input_lines_problem(inputs, dtr=False, rts=True)
        assert problem == "DSR is on, expected off (it follows DTR)"

    def test_both_wrong_lines_are_named(self):
        inputs = {"dsr": True, "cts": False, "cd": False, "ri": False}
        problem = serial_input_lines_problem(inputs, dtr=False, rts=True)
        assert "DSR is on, expected off" in problem
        assert "CTS is off, expected on" in problem

    def test_no_reading_is_a_problem(self):
        assert "no input lines" in serial_input_lines_problem(None, dtr=True, rts=True)


class TestGuidedGateBeatsEnvMarkers:
    """A guided test with its own env-var ``skipif`` still reports the
    guided-manual gate in a default run (#6985).

    pytest checks every ``skipif`` before any ``skip``, so a gate added as a
    plain ``skip`` lost to ``_needs_serial_device`` and the nightly skip guard
    saw an ``[UNEXPECTED]`` missing-env reason instead.
    """

    def test_a_default_run_skips_with_the_guided_manual_reason(self, tmp_path):
        harness_root = Path(skip_guard.__file__).resolve().parents[1]
        env_reason = missing_env_reason("TERMIHUB_TEST_UNSET", "x", "a device")
        test_file = tmp_path / "test_gated.py"
        test_file.write_text(
            textwrap.dedent(
                f"""
                import pytest

                pytestmark = pytest.mark.manual

                @pytest.mark.skipif(True, reason={env_reason!r})
                def test_needs_a_device():
                    pass
                """
            ),
            encoding="utf-8",
        )
        env = {k: v for k, v in os.environ.items() if k != skip_guard.LANE_ENV}
        env.pop("PYTEST_XDIST_WORKER", None)
        env[ARTIFACT_ROOT_ENV] = str(tmp_path / "artifacts")
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "pytest",
                "-p",
                "no:cacheprovider",
                "-p",
                "conftest",
                "--rootdir",
                str(harness_root),
                "-c",
                str(harness_root / "pyproject.toml"),
                "-rs",
                str(test_file),
            ],
            cwd=harness_root,
            env=env,
            capture_output=True,
            text=True,
            timeout=120,
        )
        out = result.stdout + result.stderr
        assert result.returncode == 0, out
        assert "guided-manual test: pass --manual to run" in out
        assert env_reason not in out
