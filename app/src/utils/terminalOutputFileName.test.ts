import { describe, it, expect } from "vitest";
import { terminalOutputBaseName, terminalOutputFileName } from "./terminalOutputFileName";

describe("terminal output file names (#10114)", () => {
  it("sanitises the tab title like Open in editor", () => {
    expect(terminalOutputBaseName("web: prod / eu")).toBe("web-prod-eu");
    expect(terminalOutputBaseName("--zsh--")).toBe("zsh");
  });

  it("falls back to terminal for an empty or all-symbol title", () => {
    expect(terminalOutputBaseName("")).toBe("terminal");
    expect(terminalOutputBaseName(" ::: ")).toBe("terminal");
  });

  it("names a saved file <tab>-<yyyyMMdd-HHmmss>.txt in local time", () => {
    const at = new Date(2026, 11, 5, 9, 4, 7).getTime();
    expect(terminalOutputFileName("web 1", at)).toBe("web-1-20261205-090407.txt");
  });
});
