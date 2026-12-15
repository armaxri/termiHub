import { describe, it, expect } from "vitest";
import { INVENTORY_FORMAT_HINT, noHostsText, readFailureTitle } from "./importFileMessages";

describe("import file messages (#6813)", () => {
  it("names the file in a “Couldn't read” title (#6972)", () => {
    expect(readFailureTitle("/home/me/hosts.csv")).toBe("Couldn't read hosts.csv");
    expect(readFailureTitle("C:\\data\\c.json")).toBe("Couldn't read c.json");
    expect(readFailureTitle(null)).toBe("Couldn't read the file");
  });

  it("repeats the accepted format when no host was found", () => {
    expect(noHostsText("/tmp/empty.csv")).toBe(
      `No hosts found in empty.csv. ${INVENTORY_FORMAT_HINT}`
    );
    expect(INVENTORY_FORMAT_HINT).toMatch(/host, label, port and user/);
    expect(INVENTORY_FORMAT_HINT).toMatch(/one host per line/);
  });
});
