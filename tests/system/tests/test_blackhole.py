"""Unit tests for the never-answering loopback endpoints (#6268).

No app, no Docker: these prove on each runner that the endpoints behave as the
live connecting-screen grade (``test_connect_progress_live.py``) relies on.
"""

from __future__ import annotations

import socket
import struct
import time

import pytest

from termihub_harness.blackhole import (
    BlackholeUnavailable,
    SilentListener,
    SynBlackhole,
    wait_until,
)


def test_silent_listener_accepts_and_never_speaks():
    with SilentListener() as listener:
        client = socket.create_connection(("127.0.0.1", listener.port), timeout=5)
        try:
            assert wait_until(lambda: listener.accepted == 1, 5)
            client.settimeout(0.5)
            with pytest.raises(socket.timeout):
                client.recv(1)  # SSH would wait here for the banner
            assert listener.open_connections() == 1
        finally:
            client.close()


def test_silent_listener_sees_the_client_close():
    with SilentListener() as listener:
        first = socket.create_connection(("127.0.0.1", listener.port), timeout=5)
        second = socket.create_connection(("127.0.0.1", listener.port), timeout=5)
        try:
            assert wait_until(lambda: listener.accepted == 2, 5)
            assert listener.open_connections() == 2
            first.close()
            assert wait_until(lambda: listener.open_connections() == 1, 5)
        finally:
            first.close()
            second.close()
        assert wait_until(lambda: listener.open_connections() == 0, 5)
        assert listener.accepted == 2


def test_silent_listener_sees_a_client_that_spoke_first_close():
    """An SSH client sends its identification line, then waits; Abort closes it (#6328).

    The unread line must not hide the close: the grade waits for no open socket.
    """
    with SilentListener() as listener:
        client = socket.create_connection(("127.0.0.1", listener.port), timeout=5)
        try:
            client.sendall(b"SSH-2.0-russh_0.65.1\r\n")
            assert wait_until(lambda: listener.accepted == 1, 5)
            assert listener.open_connections() == 1, "a client that spoke is still open"
            assert listener.open_connections() == 1, "draining must not close it"
        finally:
            client.close()
        assert wait_until(lambda: listener.open_connections() == 0, 5)


def test_silent_listener_sees_a_client_reset():
    with SilentListener() as listener:
        client = socket.create_connection(("127.0.0.1", listener.port), timeout=5)
        client.sendall(b"SSH-2.0-x\r\n")
        assert wait_until(lambda: listener.accepted == 1, 5)
        # Linger 0: close sends RST instead of FIN.
        client.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        client.close()
        assert wait_until(lambda: listener.open_connections() == 0, 5)


def test_syn_blackhole_leaves_a_connect_pending_or_says_why():
    try:
        hole = SynBlackhole().start()
    except BlackholeUnavailable as exc:
        # The live grade turns this into its allowlisted skip; here it must at
        # least name the reason rather than fail obscurely.
        assert "listener" in str(exc)
        pytest.skip(f"no SYN blackhole on this OS: {exc}")
    try:
        client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        client.settimeout(2.0)
        started = time.monotonic()
        try:
            with pytest.raises(socket.timeout):
                client.connect(("127.0.0.1", hole.port))
        finally:
            client.close()
        assert time.monotonic() - started >= 1.5, "the connect was answered, not dropped"
    finally:
        hole.stop()


def test_syn_blackhole_stop_is_idempotent():
    hole = SynBlackhole()
    hole.stop()  # never started
    try:
        hole.start()
    except BlackholeUnavailable:
        pass
    hole.stop()
    hole.stop()


def test_syn_blackhole_holds_a_retry_after_an_abandoned_attempt():
    """Abort gives up on the first connect; the Retry's connect must hang too (#6328)."""
    try:
        hole = SynBlackhole().start()
    except BlackholeUnavailable as exc:
        pytest.skip(f"no SYN blackhole on this OS: {exc}")
    try:
        for attempt in ("first attempt", "retry", "second retry"):
            client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            client.settimeout(1.0)
            try:
                client.connect(("127.0.0.1", hole.port))
            except socket.timeout:
                pass  # dropped, as wanted
            except OSError as exc:
                pytest.fail(f"the {attempt} was answered ({exc}), not dropped")
            else:
                pytest.fail(f"the {attempt} completed, not dropped")
            finally:
                client.close()
    finally:
        hole.stop()
