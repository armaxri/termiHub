import { describe, it, expect } from "vitest";
import type { RecoveryWarning } from "@/types/connection";
import { isStoreLocked, lockedCreateReason, lockedStores, lockedStoreTitle } from "./lockedStores";

function warning(
  fileName: string,
  kind: RecoveryWarning["kind"] = "newerVersion"
): RecoveryWarning {
  return { fileName, message: "m", details: null, kind };
}

describe("lockedStores (#9368)", () => {
  it("names each store a newer termiHub saved, in list order", () => {
    expect(
      lockedStores([
        warning("workspaces.json"),
        warning("embedded_servers.json"),
        warning("connections.json"),
        warning("tunnels.json"),
      ])
    ).toEqual(["connections", "tunnels", "fileServers", "workspaces"]);
  });

  it("ignores repaired files and files no list shows", () => {
    expect(
      lockedStores([warning("connections.json", "recovered"), warning("settings.json")])
    ).toEqual([]);
    expect(isStoreLocked([warning("tunnels.json")], "tunnels")).toBe(true);
    expect(isStoreLocked([warning("tunnels.json")], "connections")).toBe(false);
  });

  it("says what is locked, and why creating is off", () => {
    expect(lockedStoreTitle(["connections"])).toBe(
      "Your connections were saved by a newer termiHub"
    );
    expect(lockedStoreTitle(["tunnels", "fileServers"])).toBe(
      "Your SSH tunnels and file servers were saved by a newer termiHub"
    );
    expect(lockedCreateReason(["workspaces"])).toBe(
      "Your workspaces were saved by a newer termiHub. Get the latest version to add more."
    );
  });
});
