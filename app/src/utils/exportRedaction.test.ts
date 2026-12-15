import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/api", () => ({
  redactDiagnosticText: vi.fn(),
}));

import { redactDiagnosticText } from "@/services/api";
import { MASKED_IDENTIFIERS_NOTE, redactForExport } from "./exportRedaction";

const mockedRedact = vi.mocked(redactDiagnosticText);

describe("redactForExport (#7017)", () => {
  beforeEach(() => {
    mockedRedact.mockReset();
  });

  it("masks secrets first, then returns the backend redactor's output", async () => {
    mockedRedact.mockImplementation(async (text) => `backend(${text})`);

    const out = await redactForExport("login alice@10.0.0.7 password=hunter2");

    expect(mockedRedact).toHaveBeenCalledTimes(1);
    const sent = mockedRedact.mock.calls[0][0];
    expect(sent).not.toContain("hunter2");
    expect(sent).toContain("***redacted***");
    expect(out).toBe(`backend(${sent})`);
  });

  it("rejects instead of falling back to the unredacted text", async () => {
    mockedRedact.mockRejectedValue(new Error("redactor unavailable"));

    await expect(redactForExport("ssh alice@10.0.0.7")).rejects.toThrow("redactor unavailable");
  });

  it("names every masked kind in the shared sentence", () => {
    for (const kind of ["Secrets", "host names", "IP addresses", "usernames", "home paths"]) {
      expect(MASKED_IDENTIFIERS_NOTE).toContain(kind);
    }
  });
});
