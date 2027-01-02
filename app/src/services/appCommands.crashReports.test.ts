/**
 * #10198 — this computer's crash reports have a palette command, "Crash
 * reports…", next to Export diagnostics…, as an agent's do (#9170). It opens
 * the same list dialog the gear menu's Help group opens.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { buildAppCommands } from "./appCommands";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";

describe("the palette's Crash reports… (#10198)", () => {
  beforeEach(() => {
    useDiagnosticsDialogStore.setState({
      viewedReport: null,
      viewedAgentReport: null,
      viewedAgentReportsOf: null,
      viewedLocalReports: false,
    });
  });

  it("sits next to Export diagnostics…, with the crash reports glyph", () => {
    const commands = buildAppCommands();
    const ids = commands.map((c) => c.id);
    const command = commands.find((c) => c.id === "crash-reports");
    expect(command?.label).toBe("Crash reports…");
    expect(command?.icon).toBe(MEANING_ICONS.crashReports);
    expect(ids.indexOf("crash-reports")).toBe(ids.indexOf("export-diagnostics") + 1);
  });

  it("opens this computer's crash report list", () => {
    buildAppCommands()
      .find((c) => c.id === "crash-reports")!
      .run();
    expect(useDiagnosticsDialogStore.getState().viewedLocalReports).toBe(true);
  });
});
