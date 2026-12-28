import { describe, it, expect, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as lucide from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { remoteDesktopTabEndKind, remoteDesktopTabStatus } from "@/utils/tabStatus";
import type { GraphicalSessionState } from "@/types/remoteDesktop";
import { RemoteDesktopOverlay } from "@/components/RemoteDesktop/RemoteDesktopOverlay";
import { AgentSectionLabel } from "@/components/Sidebar/AgentNode/AgentSectionLabel";
import {
  graphicalEndCause,
  sessionEndKindOf,
  sessionEndNoticeFor,
  type DisconnectCause,
  type SessionEndKind,
} from "./dropCopy";
import { SESSION_END_ICONS, SESSION_END_TONES } from "./sessionEndIcons";
import { STATUS_ICON, isCalmSessionEnd, sessionEndMarkIcon } from "./tabStatusIcons";
import { TabStatusMark } from "./TabStatusMark";

/**
 * #8279: an ended session drew one icon in its tab and another in its pane: the
 * tab's unplug ("you disconnected") over a terminal's dropped-link banner, the
 * agent's "Session ended" unplug over rows that ended any way, a remote
 * desktop's failure octagon for a lost link. One cause now draws one icon
 * everywhere: the tab mark, the agent's group label, the terminal's notice and
 * the remote desktop's hero all take it from `SESSION_END_ICONS` by the same
 * kind of end.
 */

const KINDS: readonly SessionEndKind[] = ["exited", "ended", "user", "device", "link"];

/** The lucide glyph class (`lucide-wifi-off`) of the first icon in `html`. */
function glyphIn(html: string): string | undefined {
  return html.match(/class="[^"]*\b(lucide-[a-z0-9-]+)/)?.[1];
}

function glyphOf(Icon: lucide.LucideIcon): string | undefined {
  return glyphIn(renderToStaticMarkup(React.createElement(Icon)));
}

function tabMarkHtml(status: "disconnected" | "exited", endKind: SessionEndKind): string {
  return renderToStaticMarkup(
    React.createElement(TabStatusMark, { status, endKind, label: "Session ended", tooltip: false })
  );
}

describe("one cause draws one icon (#8279)", () => {
  it("a tab's ended mark is the notice's icon for every kind but a process exit", () => {
    for (const kind of KINDS) {
      const expected = kind === "exited" ? STATUS_ICON.exited : SESSION_END_ICONS[kind];
      expect(sessionEndMarkIcon(kind), kind).toBe(expected);
      for (const status of ["disconnected", "exited"] as const) {
        expect(glyphIn(tabMarkHtml(status, kind)), `${status}/${kind}`).toBe(glyphOf(expected));
      }
    }
  });

  it("draws the unplug only when the user disconnected", () => {
    const unplugged = KINDS.filter((k) => sessionEndMarkIcon(k) === MEANING_ICONS.disconnect);
    expect(unplugged).toEqual(["user"]);
    // An end with no known cause reads as a dropped link, as its notice does.
    expect(STATUS_ICON.disconnected).toBe(SESSION_END_ICONS.link);
    expect(sessionEndKindOf(undefined)).toBe("link");
  });

  it("keeps the notice's tone: only a dropped link or a lost device is an alert", () => {
    for (const kind of KINDS) {
      const calm = SESSION_END_TONES[kind] === "neutral";
      expect(isCalmSessionEnd(kind), kind).toBe(calm);
      expect(tabMarkHtml("disconnected", kind).includes("tab__state-dot--calm"), kind).toBe(calm);
    }
  });

  it("the terminal's notice picks its kind from the one cause-to-kind map", () => {
    const causes: DisconnectCause[] = [
      "user",
      "ended",
      "shellEnded",
      "exited",
      "server",
      "timeout",
      "network",
      "device",
      "lost",
    ];
    for (const cause of causes) {
      const notice = sessionEndNoticeFor(cause, { transport: "ssh", code: 1 });
      expect(notice.kind, cause).toBe(sessionEndKindOf(cause));
    }
    // A link the server closed under a session is a dropped link (retried
    // like one), so its tab, banner and wifi-off agree.
    expect(sessionEndKindOf("server")).toBe("link");
  });

  it("the agent's Session ended label draws the rows' shared kind as the tab mark does", () => {
    for (const kind of KINDS) {
      const html = renderToStaticMarkup(
        React.createElement(AgentSectionLabel, { endKind: kind, children: "Session ended" })
      );
      expect(glyphIn(html), kind).toBe(glyphOf(sessionEndMarkIcon(kind)));
    }
    const bare = renderToStaticMarkup(
      React.createElement(AgentSectionLabel, { children: "Session ended" })
    );
    expect(bare).not.toContain("<svg");
  });

  describe("a remote desktop's ended states", () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    afterEach(() => {
      act(() => root?.unmount());
      container?.remove();
      container = null;
      root = null;
    });

    function heroGlyph(state: GraphicalSessionState): string | undefined {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() =>
        root!.render(
          React.createElement(RemoteDesktopOverlay, {
            state,
            host: "desk.example",
            reconnectAttempt: 0,
            message: null,
            onCancel: () => {},
            onCancelConnect: () => {},
            onReconnect: () => {},
            onCloseTab: () => {},
          })
        )
      );
      const hero = container.querySelector("svg.rd-overlay__icon");
      return [...(hero?.classList ?? [])].find((c) => c.startsWith("lucide-"));
    }

    it.each([
      ["disconnected", "link"],
      ["closed", "user"],
      ["serverClosed", "ended"],
    ] as const)("%s draws the terminal's %s icon in its hero and its tab", (state, kind) => {
      expect(sessionEndKindOf(graphicalEndCause(state))).toBe(kind);
      expect(remoteDesktopTabEndKind(state)).toBe(kind);
      const expected = glyphOf(SESSION_END_ICONS[kind]);
      expect(heroGlyph(state)).toBe(expected);
      const status = remoteDesktopTabStatus(state);
      expect(status).toBe("disconnected");
      expect(glyphIn(tabMarkHtml("disconnected", kind))).toBe(expected);
    });

    it("never draws the failure octagon for a session that was up", () => {
      expect(heroGlyph("disconnected")).not.toBe(glyphOf(MEANING_ICONS.failure));
    });

    it("has no end kind for a state that is no end", () => {
      for (const state of ["active", "connecting", "reconnecting", "connectFailed"] as const) {
        expect(remoteDesktopTabEndKind(state), state).toBeUndefined();
      }
    });
  });
});
