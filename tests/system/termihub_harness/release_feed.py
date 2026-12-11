"""A loopback stand-in for the GitHub release feed the update check reads (#5388).

The app's update client fetches ``https://api.github.com/<path>`` from
``<base>/api.github.com/<path>`` when ``TERMIHUB_TEST_HTTP_BASE`` is set (a
test-bridge-only seam), so a suite can serve it any feed without a request
leaving the machine. :class:`ReleaseFeed` answers the two channels and records
every request path. A path it has no release for answers 404 with GitHub's own
body, which for the stable path is the "no stable release yet" case (#7233).
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler
from typing import Any, Mapping, Optional

from .local_http import LocalThreadingHTTPServer

STABLE_PATH = "/api.github.com/repos/armaxri/termiHub/releases/latest"
DEVELOP_PATH = "/api.github.com/repos/armaxri/termiHub/releases/tags/dev-develop-latest"
FEED_VERSION = "99.0.0"
FEED_COMMIT = "f" * 40
#: The env var that points the app's update client at a feed.
HTTP_BASE_ENV = "TERMIHUB_TEST_HTTP_BASE"

#: A newer stable release and the rolling develop pre-release.
RELEASES: dict[str, dict[str, Any]] = {
    STABLE_PATH: {
        "tag_name": f"v{FEED_VERSION}",
        "prerelease": False,
        "body": "Hermetic feed release (#5388)",
        "html_url": f"https://github.com/armaxri/termiHub/releases/tag/v{FEED_VERSION}",
    },
    DEVELOP_PATH: {
        "html_url": "https://github.com/armaxri/termiHub/releases/tag/dev-develop-latest",
        "target_commitish": FEED_COMMIT,
        "published_at": "2099-01-01T00:00:00Z",
    },
}

#: The feed while no stable release is published: only the develop pre-release.
NO_STABLE_RELEASES = {DEVELOP_PATH: RELEASES[DEVELOP_PATH]}


class ReleaseFeed:
    """A loopback GitHub-releases stand-in that records every request path."""

    def __init__(self, releases: Optional[Mapping[str, Any]] = None) -> None:
        self.paths: list[str] = []
        self.releases = RELEASES if releases is None else releases
        feed = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802 - http.server API
                feed.paths.append(self.path)
                release = feed.releases.get(self.path)
                body = json.dumps(release or {"message": "Not Found"}).encode()
                self.send_response(200 if release else 404)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args) -> None:
                pass

        self._server = LocalThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
