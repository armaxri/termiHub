import { describe, it, expect } from "vitest";
import { tftpPortNote } from "@/components/ServiceEditor/PortNote";
import { serverRowTooltip, serverUrl } from "./serverRowTooltip";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";

const HTTP: EmbeddedServerConfig = {
  id: "srv-1",
  name: "Firmware share",
  serverType: "http",
  rootDirectory: "/srv/fw",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: false,
};

describe("serverRowTooltip (#5770, #8199)", () => {
  it("gives the protocol, the URL it listens on and the folder", () => {
    expect(serverRowTooltip(HTTP)).toEqual({
      type: "HTTP",
      listen: "http://localhost:8080",
      facts: ["Serves /srv/fw"],
    });
  });

  it("leaves the TFTP port note, how it starts and the traffic to its editor", () => {
    const tip = serverRowTooltip({ ...HTTP, serverType: "tftp", port: 69, autoStart: true });
    expect(JSON.stringify(tip)).not.toMatch(/Devices|Starts|connections/);
  });

  it.each([
    [
      6969,
      false,
      "linux",
      "Devices usually ask on port 69. Set the device to port 6969, or use 69 here.",
    ],
    [69, false, "macos", "Devices ask on this port by default."],
    [69, false, "windows", "Devices ask on this port by default."],
    // That only an administrator may open it, the shared warning says (#10149).
    [69, false, "linux", "Devices ask on this port by default."],
    [69, true, "macos", "On Linux, the agent may open it only as an administrator"],
  ] as const)(
    "says what a TFTP port means to a device: %i, on an agent %s, %s",
    (port, onAgent, _platform, text) => {
      const note = tftpPortNote(port, onAgent);
      expect(note).toContain(text);
      if (!onAgent) expect(note).toBe(text);
    }
  );

  it("builds the URL from the protocol", () => {
    expect(serverUrl({ ...HTTP, serverType: "ftp", port: 21 })).toBe("ftp://127.0.0.1:21");
  });
});
