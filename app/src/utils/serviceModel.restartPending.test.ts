/**
 * "Save, apply later" (#6774): a running service shows and copies where it
 * really listens, says that saved changes wait for a restart, and offers it.
 */
import { describe, expect, it } from "vitest";
import type { SavedConnection } from "@/types/connection";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState, TunnelType } from "@/types/tunnel";
import { fileServerModel, tunnelModel, type ServiceContext } from "./serviceModel";

const CONTEXT: ServiceContext = {
  agents: [],
  connections: [
    {
      id: "shop",
      name: "shop-web",
      config: { type: "ssh", config: { host: "shop.example" } },
    } as unknown as SavedConnection,
  ],
  networkAddress: "192.168.1.20",
};
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

const local = (localHost: string, localPort: number): TunnelType => ({
  type: "local",
  config: { localHost, localPort, remoteHost: "db", remotePort: 5432 },
});

function tunnel(tunnelType: TunnelType): TunnelConfig {
  return {
    id: "t",
    name: "Shop database",
    sshConnectionId: "shop",
    tunnelType,
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

function running(over: Partial<TunnelState> = {}): TunnelState {
  return { tunnelId: "t", status: "connected", stats: STATS, ...over };
}

function server(over: Partial<EmbeddedServerConfig> = {}): EmbeddedServerConfig {
  return {
    id: "s",
    name: "Docs",
    serverType: "http",
    rootDirectory: "/srv",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
    ...over,
  };
}

function serving(over: Partial<ServerState> = {}): ServerState {
  return { serverId: "s", status: "running", stats: STATS, ...over };
}

describe("a tunnel saved with a new port while it runs (#6774)", () => {
  const saved = tunnel(local("127.0.0.1", 15433));
  const model = tunnelModel(
    saved,
    running({ boundAddress: "127.0.0.1:15432", restartPending: true }),
    CONTEXT
  );

  it("keeps the address it listens on, and Copy copies that one", () => {
    expect(model.address?.copy).toBe("localhost:15432");
    expect(model.actions.map((a) => a.id)).toContain("copyAddress");
  });

  it("says that the changes wait for a restart and offers it", () => {
    expect(model.state).toBe("running");
    expect(model.health).toBe("running");
    expect(model.restartPending).toBe(true);
    expect(model.reason).toBe("Restart to apply your changes.");
    expect(model.nextSteps).toEqual([{ id: "restart", label: "Restart" }]);
  });

  it("is plain running again once the restart applied them", () => {
    const after = tunnelModel(saved, running({ boundAddress: "127.0.0.1:15433" }), CONTEXT);
    expect(after.address?.copy).toBe("localhost:15433");
    expect(after.restartPending).toBeUndefined();
    expect(after.reason).toBeUndefined();
    expect(after.nextSteps).toEqual([]);
  });
});

describe("who can reach it follows what runs (#6774)", () => {
  it("for a tunnel saved as open to the network", () => {
    const saved = tunnel(local("0.0.0.0", 15432));
    const model = tunnelModel(
      saved,
      running({ boundAddress: "127.0.0.1:15432", restartPending: true }),
      CONTEXT
    );
    expect(model.address).toMatchObject({ copy: "localhost:15432", open: false });
    expect(model.address?.reach).toBe("only this computer");
  });

  it("for a file server saved as open to the network", () => {
    const model = fileServerModel(
      server({ bindHost: "0.0.0.0", port: 9090 }),
      serving({ boundAddress: "127.0.0.1:8080", restartPending: true }),
      CONTEXT
    );
    expect(model.address).toMatchObject({ copy: "http://localhost:8080", open: false });
    expect(model.reason).toBe("Restart to apply your changes.");
    expect(model.nextSteps.map((s) => s.id)).toEqual(["restart"]);
  });

  it("for a remote tunnel, on the SSH server", () => {
    const saved = tunnel({
      type: "remote",
      config: { remoteHost: "0.0.0.0", remotePort: 9001, localHost: "localhost", localPort: 3000 },
    });
    const model = tunnelModel(saved, running({ boundAddress: "localhost:9000" }), CONTEXT);
    expect(model.address).toMatchObject({ copy: "localhost:9000", on: "shop-web" });
  });
});

describe("the marker only where it is true (#6774)", () => {
  it("is not shown on a service that does not run", () => {
    const model = fileServerModel(
      server(),
      serving({ status: "stopped", restartPending: true }),
      CONTEXT
    );
    expect(model.restartPending).toBeUndefined();
    expect(model.nextSteps).toEqual([]);
  });

  it("gives way to a reason that matters more, and keeps the flag", () => {
    const model = tunnelModel(
      tunnel(local("127.0.0.1", 15432)),
      running({ restartPending: true, stats: { ...STATS, refused: 2, lastRefusedMs: 0 } }),
      CONTEXT
    );
    expect(model.reason).toContain("refused the connection");
    expect(model.nextSteps.map((s) => s.id)).toEqual(["edit"]);
    expect(model.restartPending).toBe(true);
  });

  it("is absent when the backend says nothing, as an older one does", () => {
    const model = fileServerModel(server(), serving(), CONTEXT);
    expect(model.address?.copy).toBe("http://localhost:8080");
    expect(model.restartPending).toBeUndefined();
  });
});

describe("the run key of a row whose changes wait (#8228)", () => {
  const runKey = (model: { actions: { id: string; shortcut?: string }[] }) =>
    model.actions.filter((a) => a.shortcut === "Space").map((a) => a.id);

  it("is Restart while changes wait, and Stop on a plain running row", () => {
    const saved = tunnel(local("127.0.0.1", 15433));
    const waits = tunnelModel(saved, running({ restartPending: true }), CONTEXT);
    expect(runKey(waits)).toEqual(["restart"]);
    expect(runKey(tunnelModel(saved, running(), CONTEXT))).toEqual(["stop"]);
    expect(runKey(fileServerModel(server(), serving({ restartPending: true }), CONTEXT))).toEqual([
      "restart",
    ]);
    expect(runKey(fileServerModel(server(), serving(), CONTEXT))).toEqual(["stop"]);
  });
});
