import { describe, it, expect } from "vitest";
import { tunnelRowTooltip } from "./tunnelRowTooltip";
import type { TunnelConfig } from "@/types/tunnel";

const LOCAL: TunnelConfig = {
  id: "t1",
  name: "Prod DB",
  sshConnectionId: "ssh-1",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
};

describe("tunnelRowTooltip (#5770, #8199)", () => {
  it("gives the type with its ssh flag and the forwarding", () => {
    expect(tunnelRowTooltip(LOCAL)).toEqual({
      type: "Local (ssh -L)",
      listen: "localhost:5432",
      to: "db:5432",
    });
  });

  it("names each tunnel type", () => {
    expect(
      tunnelRowTooltip({
        ...LOCAL,
        tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      })
    ).toEqual({ type: "Dynamic (ssh -D)", listen: "localhost:1080", to: undefined });
    expect(
      tunnelRowTooltip({
        ...LOCAL,
        tunnelType: {
          type: "remote",
          config: {
            remoteHost: "0.0.0.0",
            remotePort: 9000,
            localHost: "localhost",
            localPort: 3000,
          },
        },
      })
    ).toEqual({ type: "Remote (ssh -R)", listen: "0.0.0.0:9000", to: "localhost:3000" });
  });
});
