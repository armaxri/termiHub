/**
 * A failed Test names the editor's own button (#9890): the hints shared with
 * the connect overlay say "select “Retry”" there, but the editor's button is
 * Test.
 */
import { describe, it, expect, vi } from "vitest";
import { classifyTestFailure } from "./testResultCopy";
import { connectionErrorHint } from "@/utils/connectionErrorHints";

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: () => "macos",
}));

describe("a failed Test names the editor's Test button, never Retry (#9890)", () => {
  const cases = [
    { name: "busy serial port", error: { code: "busy", message: "busy" }, typeId: "serial" },
    {
      name: "macOS serial permission",
      error: { code: "permission_denied", message: "Permission denied" },
      typeId: "serial",
    },
    {
      name: "unavailable Docker image",
      error: { code: "image_unavailable", message: "pull failed" },
      typeId: "docker",
    },
    { name: "WSL start timeout", error: { code: "timeout", message: "t" }, typeId: "wsl" },
  ];

  for (const { name, error, typeId } of cases) {
    it(`names Test for a ${name}`, () => {
      const hint = classifyTestFailure(error, typeId, {}).hint;
      expect(hint).toContain("“Test”");
      expect(hint).not.toContain("Retry");
    });
  }

  it("leaves the connect overlay's hint naming Retry", () => {
    expect(connectionErrorHint("serial", "busy")?.text).toBe(
      "Another program is using this port. Close it, then select “Retry”."
    );
  });
});
