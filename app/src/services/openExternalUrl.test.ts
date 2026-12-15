import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";

// The suite-wide setup stubs the helper; this file tests the real one.
vi.unmock("@/services/openExternalUrl");

import { openExternalUrl } from "./openExternalUrl";

const mockedInvoke = vi.mocked(invoke);

describe("openExternalUrl (#7347)", () => {
  beforeEach(() => mockedInvoke.mockReset());

  it("hands the link to the backend, which starts the browser with the host environment", async () => {
    mockedInvoke.mockResolvedValue(undefined);
    await expect(openExternalUrl("https://example.com/docs")).resolves.toBeUndefined();
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    expect(mockedInvoke).toHaveBeenCalledWith("open_external_url", {
      url: "https://example.com/docs",
    });
  });

  it("rejects when the backend refuses the link or finds no launcher", async () => {
    // Only this command fails: other code may invoke in the background.
    mockedInvoke.mockImplementation(async (command) => {
      if (command === "open_external_url") {
        throw new Error("only http, https and mailto links can be opened");
      }
    });
    await expect(openExternalUrl("file:///etc/passwd")).rejects.toThrow(
      "only http, https and mailto links can be opened"
    );
  });
});
