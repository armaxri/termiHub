"""Loopback endpoints that never complete a connection (#6268).

A live grade of the connecting screen needs a host that never answers, and it
must behave the same on every runner. A routable-but-dead address such as
``10.255.255.1`` does not: whether it hangs, fails fast or is refused depends on
the runner's network. Both endpoints here live on ``127.0.0.1``, are created by
the test itself, and need no Docker, no privileges and no firewall rule.

:class:`SilentListener`
    Accepts every TCP connection and never sends a byte. The TCP connect
    succeeds, so it holds any protocol that waits for the server to speak
    first: SSH waits for the server's banner until its connect timeout. It also
    records each accepted connection, so a test can see that a Retry opened a
    new one and that an Abort closed the old one (no leaked session).

:class:`SynBlackhole`
    A listener whose TCP handshake never completes, so the connect itself
    hangs. Telnet needs this: its connect is finished once TCP is. On Linux the
    listener's accept queue is filled with connections it never accepts; the
    kernel then drops every further SYN without an answer. On Windows a full
    queue is *refused* instead, so the listener sets ``SO_CONDITIONAL_ACCEPT``:
    the stack then acknowledges no SYN until the application accepts it, which
    this one never does. macOS answers loopback SYNs past the backlog (it
    completes or resets them), so it has no unprivileged SYN drop at all. The endpoint therefore proves
    itself on start with a probe connect that must still be pending after
    :data:`PROBE_SECONDS`; when the OS answers instead,
    :class:`BlackholeUnavailable` says why and the caller skips.
"""

from __future__ import annotations

import errno
import select
import socket
import sys
import threading
import time
from typing import Optional

__all__ = [
    "BlackholeUnavailable",
    "PROBE_SECONDS",
    "SilentListener",
    "SynBlackhole",
]

#: How long the start-up probe connect must stay pending to prove the SYN is dropped.
PROBE_SECONDS = 1.5
#: Most connections :class:`SynBlackhole` queues before giving up on filling it.
MAX_FILLERS = 16
#: Windows' ``SO_CONDITIONAL_ACCEPT`` (``ws2def.h``); Python's ``socket`` lacks the name.
SO_CONDITIONAL_ACCEPT = 0x3002
#: How long a queued filler connect may take to complete on loopback.
FILL_SECONDS = 0.5


class BlackholeUnavailable(RuntimeError):
    """This OS answers a connect that the blackhole should leave pending."""


def _connect_pending(addr: tuple[str, int], seconds: float) -> tuple[Optional[socket.socket], str]:
    """Start a non-blocking connect to ``addr`` and wait up to ``seconds``.

    Returns ``(sock, "connected")`` when it completed, ``(None, "<error>")``
    when the OS refused or failed it, and ``(sock, "pending")`` when it is still
    in progress (the SYN went unanswered).
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setblocking(False)
    rc = sock.connect_ex(addr)
    if rc == 0:
        return sock, "connected"
    if rc not in (errno.EINPROGRESS, errno.EWOULDBLOCK, errno.EAGAIN, 10035):  # 10035: WSAEWOULDBLOCK
        sock.close()
        return None, errno.errorcode.get(rc, str(rc))
    # Windows reports a failed non-blocking connect in the "exceptional" set.
    _, writable, failed = select.select([], [sock], [sock], seconds)
    if not writable and not failed:
        return sock, "pending"
    err = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
    if err == 0 and writable:
        return sock, "connected"
    sock.close()
    return None, errno.errorcode.get(err, str(err)) if err else "failed"


class SilentListener:
    """A loopback TCP server that accepts every connection and never speaks.

    Use it as a context manager; :attr:`port` is the port to connect to.
    """

    def __init__(self) -> None:
        self._server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._server.bind(("127.0.0.1", 0))
        self._server.listen(16)
        self._server.settimeout(0.2)
        self.port: int = self._server.getsockname()[1]
        self._lock = threading.Lock()
        self._accepted: list[socket.socket] = []
        self._stop = threading.Event()
        self._thread = threading.Thread(
            target=self._accept_loop, name="silent-listener", daemon=True
        )

    def start(self) -> "SilentListener":
        self._thread.start()
        return self

    def _accept_loop(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self._server.accept()
            except (socket.timeout, BlockingIOError):
                continue
            except OSError:
                return  # closed by stop()
            conn.setblocking(False)
            with self._lock:
                self._accepted.append(conn)

    @property
    def accepted(self) -> int:
        """How many connections have been accepted so far."""
        with self._lock:
            return len(self._accepted)

    def open_connections(self) -> int:
        """How many accepted connections the client has not closed yet.

        A peer close shows as a readable socket whose peek returns no bytes
        (FIN) or an error (RST). The listener never writes, so a client has no
        other reason to make its end readable.
        """
        with self._lock:
            conns = list(self._accepted)
        alive = 0
        for conn in conns:
            if conn.fileno() == -1:
                continue
            try:
                readable, _, _ = select.select([conn], [], [], 0)
                if not readable:
                    alive += 1
                    continue
                if conn.recv(1, socket.MSG_PEEK):
                    alive += 1  # the client sent data and is still there
            except BlockingIOError:
                alive += 1
            except OSError:
                pass  # reset: closed
        return alive

    def stop(self) -> None:
        self._stop.set()
        self._server.close()
        self._thread.join(timeout=2)
        with self._lock:
            for conn in self._accepted:
                conn.close()

    def __enter__(self) -> "SilentListener":
        return self.start()

    def __exit__(self, *exc: object) -> None:
        self.stop()


class SynBlackhole:
    """A loopback port whose TCP handshake never completes (see the module doc).

    :meth:`start` raises :class:`BlackholeUnavailable` when the OS answers the
    probe connect (completes or refuses it) instead of leaving it pending.
    """

    def __init__(self) -> None:
        self._server: Optional[socket.socket] = None
        self._fillers: list[socket.socket] = []
        self.port: int = 0
        #: How the SYNs are dropped: ``"full-backlog"`` or ``"conditional-accept"``.
        self.mode: str = ""

    def start(self) -> "SynBlackhole":
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._server = server
        try:
            server.bind(("127.0.0.1", 0))
            if sys.platform.startswith("win"):
                server.setsockopt(socket.SOL_SOCKET, SO_CONDITIONAL_ACCEPT, 1)
                self.mode = "conditional-accept"
            else:
                self.mode = "full-backlog"
            # Backlog 1, not 0: BSD (macOS) reads 0 as "use somaxconn".
            server.listen(1)
            self.port = server.getsockname()[1]
            self._fill_and_probe(("127.0.0.1", self.port))
        except BaseException:
            self.stop()
            raise
        return self

    def _fill_and_probe(self, addr: tuple[str, int]) -> None:
        """Queue connects until one stays pending: the queue is then full.

        On Windows (conditional accept) the very first connect must stay
        pending. A connect that is refused means this OS answers instead.
        """
        for _ in range(MAX_FILLERS):
            sock, state = _connect_pending(addr, FILL_SECONDS)
            if state == "connected":
                assert sock is not None
                self._fillers.append(sock)
                continue
            if state != "pending":
                raise BlackholeUnavailable(
                    f"a connect to a {self.mode} listener was answered ({state}), not dropped"
                )
            assert sock is not None
            # Still pending after FILL_SECONDS: wait out the rest of the probe.
            try:
                _, writable, failed = select.select([], [sock], [sock], PROBE_SECONDS - FILL_SECONDS)
                if writable or failed:
                    err = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
                    raise BlackholeUnavailable(
                        f"the probe connect to a {self.mode} listener completed late "
                        f"(SO_ERROR={err}), so SYNs are not dropped"
                    )
            finally:
                sock.close()
            return
        raise BlackholeUnavailable(
            f"{MAX_FILLERS} connects to a {self.mode} listener all completed; its queue never filled"
        )

    def stop(self) -> None:
        for sock in self._fillers:
            sock.close()
        self._fillers.clear()
        if self._server is not None:
            self._server.close()
            self._server = None

    def __enter__(self) -> "SynBlackhole":
        return self.start()

    def __exit__(self, *exc: object) -> None:
        self.stop()


def wait_until(predicate, timeout: float, interval: float = 0.05) -> bool:
    """Poll ``predicate`` until truthy or ``timeout`` seconds pass (unit-test helper)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return bool(predicate())
