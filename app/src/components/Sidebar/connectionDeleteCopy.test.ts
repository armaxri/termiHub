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
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { describeConnectionDelete, findTunnelDependents } from "./connectionDeleteCopy";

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

const tunnel = (id: string, via: string): TunnelConfig => ({
  id,
  name: id,
  sshConnectionId: via,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
  },
  autoStart: false,
  reconnectOnDisconnect: false,
});
const running = (tunnelId: string): TunnelState => ({
  tunnelId,
  status: "connected",
  stats: {} as TunnelState["stats"],
});

describe("describeConnectionDelete — SSH tunnels that route through it (#10236)", () => {
  it("names the one tunnel and always asks", () => {
    useAppStore.setState({
      tunnels: [tunnel("db-forward", "prod-db"), tunnel("other", "build")],
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toContain("This connection is used by the SSH tunnel “db-forward”.");
    expect((d.details ?? []).join(" ")).not.toContain("other");
    expect(d.alwaysAsk).toBe(true);
  });

  it("counts and names several tunnels", () => {
    useAppStore.setState({
      tunnels: [tunnel("a", "prod-db"), tunnel("b", "prod-db"), tunnel("c", "prod-db")],
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toContain("This connection is used by 3 SSH tunnels: “a”, “b” and “c”.");
  });

  it("caps a long tunnel list and words a bulk delete", () => {
    useAppStore.setState({
      tunnels: ["a", "b", "c", "d", "e", "f"].map((id) =>
        tunnel(id, id < "d" ? "prod-db" : "build")
      ),
    });
    const d = describeConnectionDelete(connections, ["prod-db", "build"]);
    expect(d.details).toContain(
      "These connections are used by 6 SSH tunnels: “a”, “b” and 4 more."
    );
  });

  it("says a running tunnel will stop", () => {
    useAppStore.setState({
      tunnels: [tunnel("db-forward", "prod-db"), tunnel("idle", "prod-db")],
      tunnelStates: { "db-forward": running("db-forward") },
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toContain(
      "This connection is used by 2 SSH tunnels: “db-forward” and “idle”."
    );
    expect(d.details).toContain("“db-forward” is running and will stop.");
    expect((d.details ?? []).join(" ")).not.toContain("“idle” is running");
  });

  it("folds the running clause into the sentence for one tunnel", () => {
    useAppStore.setState({
      tunnels: [tunnel("db-forward", "prod-db")],
      tunnelStates: { "db-forward": running("db-forward") },
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toEqual([
      "This connection is used by the SSH tunnel “db-forward”, which is running and will stop.",
    ]);
  });

  it("says several running tunnels will stop", () => {
    useAppStore.setState({
      tunnels: [tunnel("a", "prod-db"), tunnel("b", "prod-db")],
      tunnelStates: { a: running("a"), b: running("b") },
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toContain("“a” and “b” are running and will stop.");
  });

  it("says “also” after a jump-host sentence", () => {
    useAppStore.setState({ tunnels: [tunnel("db-forward", "bastion")] });
    const d = describeConnectionDelete([conn("bastion"), jumpUser("app", "bastion")], ["bastion"]);
    expect(d.details).toContain("It is also used by the SSH tunnel “db-forward”.");
  });

  it("says nothing about tunnels when none uses it", () => {
    useAppStore.setState({ tunnels: [tunnel("other", "build")] });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect((d.details ?? []).join(" ")).not.toContain("tunnel");
    expect(d.alwaysAsk).toBe(false);
  });
});

describe("findTunnelDependents (#10236)", () => {
  it("returns the tunnels whose SSH connection is one of the ids", () => {
    const tunnels = [tunnel("a", "x"), tunnel("b", "y"), tunnel("c", "z")];
    expect(findTunnelDependents(tunnels, ["x", "z"]).map((t) => t.id)).toEqual(["a", "c"]);
    expect(findTunnelDependents(tunnels, [])).toEqual([]);
  });
});
