/** Which open tabs can back the transfer view's remote pane (#3558). */
import { describe, it, expect } from "vitest";
import type { ConnectionTypeInfo } from "@/services/api";
import type { TabContent } from "@/types/terminal";
import { transferRemoteOptions } from "./transferViewRemotes";

function typeInfo(typeId: string, fileBrowser: boolean): ConnectionTypeInfo {
  return { typeId, capabilities: { fileBrowser } } as unknown as ConnectionTypeInfo;
}

function tab(id: string, partial: Partial<TabContent>): TabContent {
  return {
    id,
    sessionId: `s-${id}`,
    title: id,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    ...partial,
  } as TabContent;
}

const types = [typeInfo("ssh", true), typeInfo("telnet", false), typeInfo("ftp", true)];

describe("transferRemoteOptions", () => {
  it("lists connected remote tabs whose type can browse files", () => {
    const options = transferRemoteOptions(
      [
        tab("a", {}),
        tab("b", { connectionType: "telnet" }),
        tab("c", { connectionType: "local" }),
        tab("d", { connectionType: "ftp", contentType: "file-browser" }),
        tab("e", { contentType: "editor" }),
        tab("f", { sessionId: null }),
      ],
      types,
      []
    );
    expect(options.map((o) => o.tabId)).toEqual(["a", "d"]);
    expect(options[0]).toEqual({
      tabId: "a",
      title: "a",
      hint: null,
      sessionId: "s-a",
      kind: "session",
    });
  });

  it("honours a connection's file-browser opt-out", () => {
    const optedOut = tab("a", {
      config: { type: "ssh", config: { enableFileBrowser: false } },
    });
    expect(transferRemoteOptions([optedOut], types, [])).toEqual([]);
  });

  it("includes agent sessions whose agent type can browse files", () => {
    const agentTab = tab("g", {
      connectionType: "remote-session",
      config: { type: "remote-session", config: { agentId: "ag", sessionType: "local" } },
    });
    const agents = [{ id: "ag", capabilities: { connectionTypes: [typeInfo("local", true)] } }];
    expect(transferRemoteOptions([agentTab], types, agents).map((o) => o.tabId)).toEqual(["g"]);
    const noFiles = [{ id: "ag", capabilities: { connectionTypes: [typeInfo("local", false)] } }];
    expect(transferRemoteOptions([agentTab], types, noFiles)).toEqual([]);
  });

  it("leaves out an agent's sessions while the agent turned its file browser off (#9472)", () => {
    const agentTab = tab("g", {
      connectionType: "remote-session",
      config: { type: "remote-session", config: { agentId: "ag", sessionType: "local" } },
    });
    const off = [
      {
        id: "ag",
        capabilities: { connectionTypes: [typeInfo("local", true)] },
        agentSettings: { enableFileBrowser: false },
      },
    ];
    expect(transferRemoteOptions([agentTab], types, off)).toEqual([]);
  });

  it("matches an agent shell tab (`sessionType: shell`) to the agent's `local` type (#4017)", () => {
    // Regression: the agent reports its shell backend as `local`, while the
    // New Shell Session tab says `shell`, so the lookup missed and the tab was
    // treated as unable to browse files.
    const shellTab = tab("h", {
      connectionType: "remote-session",
      config: { type: "remote-session", config: { agentId: "ag", sessionType: "shell" } },
    });
    const agents = [{ id: "ag", capabilities: { connectionTypes: [typeInfo("local", true)] } }];
    expect(transferRemoteOptions([shellTab], types, agents).map((o) => o.tabId)).toEqual(["h"]);
  });

  it("labels twin tabs as the tab strip does, with the host they browse (#9290)", () => {
    const config = { type: "ssh", config: { host: "web-01.example", username: "deploy" } };
    const twin = { title: "web-01", connectionId: "conn-web", config } as Partial<TabContent>;
    const options = transferRemoteOptions([tab("a", twin), tab("b", twin)], types, []);
    expect(options.map((o) => o.title)).toEqual(["web-01", "web-01 (2)"]);
    expect(options.map((o) => o.hint)).toEqual([
      "deploy@web-01.example (SFTP)",
      "deploy@web-01.example (SFTP)",
    ]);
  });

  it("names the tab's kind when a terminal and a file browser would read the same", () => {
    const config = { type: "ssh", config: { host: "web-01.example" } };
    const same = { title: "web-01", connectionId: "conn-web", config } as Partial<TabContent>;
    const options = transferRemoteOptions(
      [tab("a", same), tab("b", { ...same, contentType: "file-browser" })],
      types,
      []
    );
    expect(options.map((o) => o.hint)).toEqual([
      "web-01.example (SFTP) · terminal",
      "web-01.example (SFTP) · file browser",
    ]);
  });

  it("lists a remote desktop with a ready file route by its route (#9290)", () => {
    const desk = tab("v", {
      title: "desk.example",
      connectionType: "vnc",
      contentType: "remote-desktop",
      config: { type: "vnc", config: { host: "desk.example" } },
    });
    const route = {
      channel: { kind: "ssh" as const, host: "desk.example", user: "arne", sameHost: true },
      defaultDir: "/home/arne",
    };
    expect(transferRemoteOptions([desk], types, [])).toEqual([]);
    expect(transferRemoteOptions([desk], types, [], { v: route })).toEqual([
      {
        tabId: "v",
        title: "desk.example · SFTP",
        hint: "arne@desk.example",
        sessionId: "s-v",
        kind: "remote-desktop",
        route,
      },
    ]);
    const agentRoute = { ...route, channel: { ...route.channel, kind: "agent" as const } };
    expect(transferRemoteOptions([desk], types, [], { v: agentRoute })[0].title).toBe(
      "desk.example · agent"
    );
  });
});
