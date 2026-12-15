/**
 * "Save and run" on an automation that answers output targeted the active SSH
 * tab, not the terminal it watches (#6700).
 */
import { describe, expect, it } from "vitest";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import type { TerminalTab } from "@/types/terminal";
import { saveRunTarget } from "./saveRunTarget";

const tab = (id: string, connectionId: string | undefined, contentType = "terminal") =>
  ({ id, title: id, connectionId, contentType }) as unknown as TerminalTab;
const watching = (...connectionIds: string[]): AutomationTrigger =>
  ({ kind: "on-output-match", connectionIds, pattern: "x" }) as AutomationTrigger;

const local = tab("local", "conn-local");
const ssh = tab("ssh", "conn-ssh");
const settings = tab("settings", undefined, "settings");

describe("saveRunTarget", () => {
  it("is the active terminal without an output trigger", () => {
    expect(saveRunTarget([local, ssh], ssh, [])).toBe(ssh);
    expect(saveRunTarget([local, ssh], ssh, [{ kind: "hotkey", binding: "F9" }])).toBe(ssh);
  });

  it("is the watched terminal, not the active one (#6700)", () => {
    expect(saveRunTarget([local, ssh], ssh, [watching("conn-local")])).toBe(local);
  });

  it("keeps the active terminal when it is watched", () => {
    expect(saveRunTarget([local, ssh], ssh, [watching("conn-local", "conn-ssh")])).toBe(ssh);
  });

  it("falls back to the active terminal when no watched one is open", () => {
    expect(saveRunTarget([local, ssh], ssh, [watching("conn-gone")])).toBe(ssh);
  });

  it("is null without a terminal to run in", () => {
    expect(saveRunTarget([settings], settings, [])).toBeNull();
    expect(saveRunTarget([settings], null, [watching("conn-local")])).toBeNull();
  });
});
