import { describe, expect, it } from "vitest";
import { permanentFailureHint } from "./permanentFailureHint";

describe("permanentFailureHint (#6522)", () => {
  it("names what must change for a cause that will not go away by itself", () => {
    expect(permanentFailureHint("Permission denied")).toMatch(/permissions/);
    expect(permanentFailureHint("EACCES: access denied")).toMatch(/permissions/);
    expect(permanentFailureHint("Operation not permitted")).toMatch(/permissions/);
    expect(permanentFailureHint("No space left on device")).toMatch(/free space/);
    expect(permanentFailureHint("Disk quota exceeded")).toMatch(/free space/);
    expect(permanentFailureHint("No such file or directory")).toMatch(/path exists/);
  });

  it("gives no hint for a transient cause, where Retry may help", () => {
    expect(permanentFailureHint("Connection reset by peer")).toBeNull();
    expect(permanentFailureHint("Operation timed out")).toBeNull();
  });

  it("gives the permission hint for a refusal known by its code, whatever the text", () => {
    expect(permanentFailureHint("", { permission: true })).toBe(
      "Retry won't help until the permissions allow it."
    );
    expect(permanentFailureHint("boom", { permission: true })).toMatch(/permissions/);
    expect(permanentFailureHint("boom")).toBeNull();
  });

  it("reads the file browser's own plain reasons as permanent (#8804)", () => {
    expect(permanentFailureHint("Couldn't open “secret”: you don't have permission.")).toMatch(
      /permissions/
    );
    expect(permanentFailureHint("Couldn't open “gone”: it no longer exists.")).toMatch(
      /path exists/
    );
    expect(permanentFailureHint("Couldn't open “srv”: the connection was lost.")).toBeNull();
  });

  describe("typed cause (#9130)", () => {
    it("decides by the cause before the text", () => {
      expect(permanentFailureHint("Failure", { kind: "disk_full" })).toBe(
        "Retry won't help until there is free space."
      );
      expect(permanentFailureHint("SSH error: x", { kind: "permission_denied" })).toBe(
        "Retry won't help until the permissions allow it."
      );
      expect(permanentFailureHint("x", { kind: "not_found" })).toBe(
        "Retry won't help until the path exists."
      );
    });

    it("gives a transient cause no hint whatever its text says", () => {
      expect(permanentFailureHint("host not found", { kind: "connection_lost" })).toBeNull();
      expect(permanentFailureHint("Permission denied", { kind: "timeout" })).toBeNull();
    });

    it("reads the text when the cause is unknown", () => {
      expect(permanentFailureHint("No space left on device", { kind: "other" })).toMatch(
        /free space/
      );
    });
  });
});
