import { describe, expect, it } from "vitest";
import { connectFailureTitle, reconnectFailureTitle } from "./failureTitles";

describe("failure titles (#8558)", () => {
  it("names the target with curly quotes after 'to'", () => {
    expect(connectFailureTitle("prod-db")).toBe("Couldn't connect to “prod-db”");
    expect(reconnectFailureTitle("Build server behind the VPN")).toBe(
      "Couldn't reconnect to “Build server behind the VPN”"
    );
  });

  it("trims the name and drops the target when there is none", () => {
    expect(connectFailureTitle("  pi  ")).toBe("Couldn't connect to “pi”");
    expect(connectFailureTitle("   ")).toBe("Couldn't connect");
    expect(connectFailureTitle(undefined)).toBe("Couldn't connect");
    expect(reconnectFailureTitle(null)).toBe("Couldn't reconnect");
  });
});
