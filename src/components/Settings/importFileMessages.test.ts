import { describe, it, expect } from "vitest";
import { INVENTORY_FORMAT_HINT, noHostsText, readFailureText } from "./importFileMessages";

describe("import file messages (#6813)", () => {
  it("names the file and the backend's reason", () => {
    expect(
      readFailureText("/home/me/hosts.csv", {
        code: "file_operation_failed",
        message: "line 4: it is not a text file",
      })
    ).toBe("Could not read hosts.csv: line 4: it is not a text file");
    expect(readFailureText("C:\\data\\c.json", new Error("denied"))).toBe(
      "Could not read c.json: denied"
    );
    expect(readFailureText("/tmp/x.csv", "")).toBe("Could not read x.csv.");
  });

  it("repeats the accepted format when no host was found", () => {
    expect(noHostsText("/tmp/empty.csv")).toBe(
      `No hosts found in empty.csv. ${INVENTORY_FORMAT_HINT}`
    );
    expect(INVENTORY_FORMAT_HINT).toMatch(/host, label, port and user/);
    expect(INVENTORY_FORMAT_HINT).toMatch(/one host per line/);
  });
});
