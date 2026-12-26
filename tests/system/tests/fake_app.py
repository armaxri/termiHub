"""A fake app: a WebSocket client that answers bridge commands.

Lets the harness (bridge server + transport + Driver + sequential-connection
handling) be tested end-to-end without building the real desktop app. It plays
the role the in-app bridge plays in production — connect out, answer
``{id, command}`` envelopes with ``{id, response}`` — driven by a handler that
mimics the TypeScript dispatcher's behavior.
"""

from __future__ import annotations

import asyncio
import json
import threading
from typing import Any, Callable

import websockets

Handler = Callable[[dict[str, Any]], dict[str, Any]]

# Bridge actions ``dispatcher_like`` deliberately does NOT answer (it replies
# ``unhandled``). Together with the actions it does handle, this must cover
# ``termihub_harness.protocol.BRIDGE_ACTIONS`` exactly — the contract test
# (test_bridge_protocol_contract.py) fails otherwise, so a new command
# forces a conscious choice: fake it here, or list it as unhandled.
UNHANDLED_ACTIONS: frozenset[str] = frozenset(
    {
        # Needs a real DOM / canvas / Monaco instance to mean anything.
        "type",
        "getText",
        "getAttribute",
        "getFocused",
        "measureElement",
        "scrollIntoView",
        "selectOptions",
        "renderSettled",
        "sampleCanvas",
        "editorCursor",
        # Needs a real xterm and its link provider under the pointer.
        "pointTerminal",
        # Needs the real agent transport.
        "severAgentTransport",
        # Needs a real serial port's modem-status lines.
        "readSerialInputLines",
        # Projection verbs need the real backend substrate; they are exercised
        # live by test_projection_bridge.py (integration lane).
        "projectionSubscribe",
        "projectionDispatch",
        "projectionState",
        "projectionDropNext",
        "projectionResync",
        "projectionUnsubscribe",
    }
)


class FakeApp:
    """A controllable stand-in for the in-app bridge over a real WebSocket."""

    def __init__(
        self, port: int, handler: Handler, *, window: str | None = None
    ) -> None:
        # ``window`` tags the connection like a real window's page does (#3720);
        # ``None`` dials untagged, as a single-window (legacy) app build would.
        self._url = f"ws://127.0.0.1:{port}"
        if window is not None:
            self._url += f"/?window={window}"
        self._handler = handler
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._stop: asyncio.Future | None = None
        self._ready = threading.Event()

    def start(self) -> "FakeApp":
        self._thread = threading.Thread(target=self._run, name="fake-app", daemon=True)
        self._thread.start()
        if not self._ready.wait(5):
            raise RuntimeError("fake app failed to connect")
        return self

    def stop(self) -> None:
        loop, stop = self._loop, self._stop
        if loop is not None and stop is not None:
            loop.call_soon_threadsafe(lambda: stop.done() or stop.set_result(None))
        if self._thread is not None:
            self._thread.join(timeout=3)

    def __enter__(self) -> "FakeApp":
        return self.start()

    def __exit__(self, *_exc: object) -> None:
        self.stop()

    def _run(self) -> None:
        loop = asyncio.new_event_loop()
        self._loop = loop
        asyncio.set_event_loop(loop)
        self._stop = loop.create_future()
        loop.run_until_complete(self._main())
        loop.close()

    async def _main(self) -> None:
        async with websockets.connect(self._url) as ws:
            self._ready.set()
            reader = asyncio.ensure_future(self._read(ws))
            assert self._stop is not None
            await self._stop
            reader.cancel()

    async def _read(self, ws: Any) -> None:
        async for message in ws:
            envelope = json.loads(message)
            response = self._handler(envelope["command"])
            await ws.send(json.dumps({"id": envelope["id"], "response": response}))


def dispatcher_like(
    terminal_text: str = "",
    state: dict | None = None,
    computed_styles: dict | None = None,
    values: dict | None = None,
    viewport: dict | None = None,
    inspection: dict | None = None,
    measurement: dict | None = None,
    webgl_lost: bool = True,
    webgl_frame: dict | None = None,
    cell_rows: list | None = None,
    output_tap: dict | None = None,
    frontend_log: list | None = None,
    js_errors: list | None = None,
    screenshot: str | None = None,
    coverage: str | None = None,
    coverage_chunk: int = 4 * 1024 * 1024,
) -> Handler:
    """A handler that mimics the real dispatcher for the common command set.

    ``computed_styles`` is keyed by ``(testId or "")`` → ``{property: value}`` so
    ``getComputedStyle`` (with or without a ``testId``) can be answered.
    ``values`` is keyed by ``testId`` → live control value for ``getValue``.
    ``viewport`` is the ``{viewportY, baseY}`` returned by ``getTerminalViewport``.
    ``inspection`` is the value ``inspectTerminal`` returns (no marks, no images, no selection
    by default); the inspected tab ids are recorded under ``inspections``.
    ``measurement`` is the value ``measureTerminal`` returns and ``webgl_lost``
    what ``loseTerminalWebglContext`` answers; their tab ids are recorded under
    ``measurements`` / ``contextLosses``. ``webgl_frame`` is the value
    ``readTerminalWebglFrame`` returns (tab ids recorded under ``webglReads``).
    ``cell_rows`` is the value ``readTerminalCells`` returns; its
    ``(tabId, contains)`` pairs are recorded under ``cellReads`` and each
    ``compose`` command under ``compositions`` and each ``terminalKey`` as
    ``(tabId, key)`` under ``terminalKeys``.
    ``output_tap`` is the value ``readTerminalOutput`` returns (tab ids recorded
    under ``outputReads``); ``frontend_log`` the entries ``readFrontendLog``
    filters by its ``contains`` substring; ``js_errors`` the records
    ``getJsErrors`` answers from its ``since`` cursor (``seq`` = list index).
    ``screenshot`` is the data URL returned by the ``screenshot`` command.
    ``coverage`` is the serialized ``window.__coverage__`` that ``readCoverage``
    pages through in ``coverage_chunk``-character chunks (``None`` = an
    uninstrumented build, answered with ``null``).
    """
    state = state or {}
    computed_styles = computed_styles or {}
    values = values or {}
    viewport = viewport or {"viewportY": 0, "baseY": 0}
    inspection = inspection or {"commandMarks": None, "inlineImages": None, "selection": None}
    measurement = measurement or {"grid": {"cols": 80, "rows": 24}, "proposed": None}
    recorded: dict[str, list] = {
        "clicks": [],
        "doubleClicks": [],
        "resizes": [],
        "input": [],
        "drags": [],
        "selects": [],
        "contextMenus": [],
        "pressedKeys": [],
        "terminalKeys": [],
        "dragTos": [],
        "scrolls": [],
        "inspections": [],
        "measurements": [],
        "contextLosses": [],
        "webglReads": [],
        "cellReads": [],
        "outputReads": [],
        "compositions": [],
        "events": [],
        "exits": [],
        "dialogStubs": [],
    }

    def handle(command: dict[str, Any]) -> dict[str, Any]:
        action = command.get("action")
        if action == "click":
            recorded["clicks"].append(command["testId"])
            return {"ok": True, "action": "click"}
        if action == "doubleClick":
            recorded["doubleClicks"].append(command["testId"])
            return {"ok": True, "action": "doubleClick"}
        if action == "resizeWindow":
            recorded["resizes"].append(
                {"width": command["width"], "height": command["height"]}
            )
            return {"ok": True, "action": "resizeWindow"}
        if action == "select":
            recorded["selects"].append({"testId": command["testId"], "value": command["value"]})
            return {"ok": True, "action": "select"}
        if action == "contextMenu":
            recorded["contextMenus"].append(command["testId"])
            return {"ok": True, "action": "contextMenu"}
        if action == "closeMenus":
            # The fake page never has a menu open.
            return {"ok": True, "action": "closeMenus", "value": []}
        if action == "pressKey":
            recorded["pressedKeys"].append(command["key"])
            return {"ok": True, "action": "pressKey"}
        if action == "terminalKey":
            recorded["terminalKeys"].append((command.get("tabId"), command["key"]))
            return {"ok": True, "action": "terminalKey"}
        if action == "dragTo":
            drag = {"from": command["fromTestId"], "to": command["toTestId"]}
            # Held modifiers / mid-drag observe only appear when requested.
            for key in ("modifiers", "observe"):
                if key in command:
                    drag[key] = command[key]
            recorded["dragTos"].append(drag)
            if "observe" not in command:
                return {"ok": True, "action": "dragTo"}
            # Report every observed id as a present element carrying a valid drop
            # highlight — the shape the dispatcher's mid-drag snapshot returns.
            observed = {
                test_id: {
                    "exists": True,
                    "text": "",
                    "attributes": {"data-testid": test_id, "data-drop-highlight": "valid"},
                }
                for test_id in command["observe"]
            }
            return {"ok": True, "action": "dragTo", "value": observed}
        if action == "drag":
            recorded["drags"].append(
                {"testId": command["testId"], "dx": command["dx"], "dy": command.get("dy")}
            )
            return {"ok": True, "action": "drag"}
        if action == "getComputedStyle":
            styles = computed_styles.get(command.get("testId") or "", {})
            return {
                "ok": True,
                "action": "getComputedStyle",
                "value": styles.get(command["property"], ""),
            }
        if action == "terminalInput":
            recorded["input"].append(command["text"])
            return {"ok": True, "action": "terminalInput"}
        if action == "scrollTerminal":
            recorded["scrolls"].append(
                {
                    "lines": command.get("lines"),
                    "toBottom": command.get("toBottom"),
                    "tabId": command.get("tabId"),
                }
            )
            return {"ok": True, "action": "scrollTerminal"}
        if action == "getTerminalViewport":
            return {"ok": True, "action": "getTerminalViewport", "value": viewport}
        if action == "inspectTerminal":
            recorded["inspections"].append(command.get("tabId"))
            return {"ok": True, "action": "inspectTerminal", "value": inspection}
        if action == "measureTerminal":
            recorded["measurements"].append(command.get("tabId"))
            return {"ok": True, "action": "measureTerminal", "value": measurement}
        if action == "loseTerminalWebglContext":
            recorded["contextLosses"].append(command.get("tabId"))
            return {"ok": True, "action": "loseTerminalWebglContext", "value": webgl_lost}
        if action == "readTerminalWebglFrame":
            recorded["webglReads"].append(command.get("tabId"))
            return {"ok": True, "action": "readTerminalWebglFrame", "value": webgl_frame}
        if action == "readTerminalOutput":
            recorded["outputReads"].append(command.get("tabId"))
            tap = output_tap or {
                "output": terminal_text,
                "written": len(terminal_text),
                "writes": 1,
                "truncated": False,
                "msSinceLastWrite": 0,
            }
            return {"ok": True, "action": "readTerminalOutput", "value": tap}
        if action == "getJsErrors":
            since = command.get("since") or 0
            errors = [e for e in (js_errors or []) if e.get("seq", 0) >= since]
            value = {
                "pageId": "fake-page",
                "cursor": len(js_errors or []),
                "dropped": 0,
                "errors": errors,
            }
            return {"ok": True, "action": "getJsErrors", "value": value}
        if action == "readFrontendLog":
            needle = command.get("contains")
            entries = [
                e for e in (frontend_log or []) if not needle or needle in e.get("message", "")
            ]
            return {"ok": True, "action": "readFrontendLog", "value": entries}
        if action == "readTerminalCells":
            recorded["cellReads"].append((command.get("tabId"), command.get("contains")))
            return {"ok": True, "action": "readTerminalCells", "value": cell_rows or []}
        if action == "compose":
            recorded["compositions"].append(
                {
                    "testId": command.get("testId"),
                    "tabId": command.get("tabId"),
                    "updates": command["updates"],
                    "commit": command["commit"],
                }
            )
            return {"ok": True, "action": "compose"}
        if action == "readTerminal":
            return {"ok": True, "action": "readTerminal", "value": terminal_text}
        if action == "getState":
            path = command.get("path")
            value = state if path is None else state.get(path)
            if path is not None and path not in state:
                return {"ok": False, "action": "getState", "error": f"no path {path}"}
            return {"ok": True, "action": "getState", "value": value}
        if action == "getValue":
            return {"ok": True, "action": "getValue", "value": values.get(command["testId"], "")}
        if action == "exists":
            return {"ok": True, "action": "exists", "value": True}
        if action == "emitEvent":
            if not command.get("event"):
                return {"ok": False, "action": "emitEvent", "error": "event name is required"}
            recorded["events"].append(
                {"event": command["event"], "payload": command.get("payload")}
            )
            return {"ok": True, "action": "emitEvent"}
        if action == "closeWindow":
            return {"ok": True, "action": "closeWindow"}
        if action == "listWindows":
            return {"ok": True, "action": "listWindows", "value": [{"label": "main"}]}
        if action == "windowGeometry":
            rect = {"x": 0, "y": 0, "width": 1280, "height": 800}
            monitor = {"name": "fake", "scaleFactor": 1, "bounds": rect, "workArea": rect}
            return {
                "ok": True,
                "action": "windowGeometry",
                "value": {
                    "label": "main",
                    "scaleFactor": 1,
                    "outer": rect,
                    "inner": rect,
                    "monitors": [monitor],
                },
            }
        if action == "moveWindow":
            return {"ok": True, "action": "moveWindow"}
        if action == "osInputProbe":
            return {
                "ok": True,
                "action": "osInputProbe",
                "value": {
                    "events": [],
                    "devicePixelRatio": 1,
                    "innerWidth": 1280,
                    "innerHeight": 800,
                    "hasFocus": True,
                },
            }
        if action == "forceHover":
            return {"ok": True, "action": "forceHover", "value": {"rules": 0}}
        if action == "readCoverage":
            if coverage is None:
                return {"ok": True, "action": "readCoverage", "value": None}
            offset = command.get("offset") or 0
            return {
                "ok": True,
                "action": "readCoverage",
                "value": {
                    "total": len(coverage),
                    "offset": offset,
                    "chunk": coverage[offset : offset + coverage_chunk],
                },
            }
        if action == "exitApp":
            recorded["exits"].append(True)
            return {"ok": True, "action": "exitApp"}
        if action == "stubNativeDialog":
            if command.get("kind") not in ("open", "save"):
                return {
                    "ok": False,
                    "action": "stubNativeDialog",
                    "error": 'kind must be "open" or "save"',
                }
            recorded["dialogStubs"].append(
                {"kind": command["kind"], "path": command.get("path")}
            )
            return {"ok": True, "action": "stubNativeDialog"}
        if action == "screenshot":
            if screenshot is None:
                return {"ok": False, "action": "screenshot", "error": "capture unavailable"}
            return {"ok": True, "action": "screenshot", "value": screenshot}
        return {"ok": False, "action": action or "?", "error": f"unhandled {action}"}

    handle.recorded = recorded  # type: ignore[attr-defined]
    return handle
