/**
 * #8957: deleting a saved connection names the workspaces that open it — their
 * tabs then show as a deleted connection's placeholder.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import { describeConnectionDelete } from "./connectionDeleteCopy";

const conn = (id: string): SavedConnection => ({
  id,
  name: id,
  folderId: null,
  config: { type: "ssh", config: { host: `${id}.example` } },
});
const connections = [conn("prod-db"), conn("build")];

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
});

describe("describeConnectionDelete — workspaces that open the connection (#8957)", () => {
  it("names the one workspace that opens it and always asks", () => {
    useAppStore.setState({
      workspaces: [
        { id: "w1", name: "Release night", connectionCount: 2, connectionRefs: ["prod-db"] },
        { id: "w2", name: "Daily", connectionCount: 1, connectionRefs: ["build"] },
      ],
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toContain("Workspace “Release night” opens it.");
    expect((d.details ?? []).join(" ")).not.toContain("Daily");
    expect(d.alwaysAsk).toBe(true);
  });

  it("names several workspaces for a bulk delete", () => {
    useAppStore.setState({
      workspaces: [
        { id: "w1", name: "Release night", connectionCount: 1, connectionRefs: ["prod-db"] },
        { id: "w2", name: "Daily", connectionCount: 1, connectionRefs: ["build"] },
      ],
    });
    const d = describeConnectionDelete(connections, ["prod-db", "build"]);
    expect(d.details).toContain("Workspaces “Release night” and “Daily” open them.");
  });

  it("says nothing about workspaces when none opens it", () => {
    useAppStore.setState({
      workspaces: [{ id: "w1", name: "Empty", connectionCount: 0 }],
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect((d.details ?? []).join(" ")).not.toContain("Workspace");
    expect(d.alwaysAsk).toBe(false);
  });
});

const jumpUser = (id: string, via: string): SavedConnection => ({
  id,
  name: id,
  folderId: null,
  config: {
    type: "ssh",
    config: {
      host: `${id}.example`,
      proxyJump: [{ connectionId: via, host: "", port: 22, username: "", authMethod: "key" }],
    },
  },
});
const routeUser = (id: string, via: string): SavedConnection => ({
  id,
  name: id,
  folderId: null,
  config: { type: "vnc", config: { host: `${id}.example`, fileTransferVia: via } },
});

describe("describeConnectionDelete — counted, capped dependents (#9022)", () => {
  it("says “1 other connection” for one jump-host user", () => {
    const d = describeConnectionDelete([conn("bastion"), jumpUser("app", "bastion")], ["bastion"]);
    expect(d.details).toContain(
      "This connection is used as a jump host by 1 other connection: “app”."
    );
    expect((d.details ?? []).join(" ")).not.toContain("(s)");
  });

  it("says “3 other connections” and names all three", () => {
    const d = describeConnectionDelete(
      [
        conn("bastion"),
        jumpUser("a", "bastion"),
        jumpUser("b", "bastion"),
        jumpUser("c", "bastion"),
      ],
      ["bastion"]
    );
    expect(d.details).toContain(
      "This connection is used as a jump host by 3 other connections: “a”, “b” and “c”."
    );
  });

  it("caps a long jump-host list with “and N more”", () => {
    const users = ["a", "b", "c", "d", "e", "f"].map((id) => jumpUser(id, "bastion"));
    const d = describeConnectionDelete([conn("bastion"), ...users], ["bastion"]);
    expect(d.details).toContain(
      "This connection is used as a jump host by 6 other connections: “a”, “b” and 4 more."
    );
  });

  it("counts and caps the file-transfer route users too", () => {
    const users = ["v1", "v2", "v3", "v4", "v5"].map((id) => routeUser(id, "tiger"));
    const d = describeConnectionDelete([conn("tiger"), ...users], ["tiger"]);
    expect(d.details).toContain(
      "This connection is used as the file-transfer route by 5 other connections: “v1”, “v2” and 3 more."
    );
    const one = describeConnectionDelete([conn("tiger"), routeUser("v1", "tiger")], ["tiger"]);
    expect(one.details).toContain(
      "This connection is used as the file-transfer route by 1 other connection: “v1”."
    );
  });
});
