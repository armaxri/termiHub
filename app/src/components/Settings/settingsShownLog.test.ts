import { describe, it, expect, vi, beforeEach } from "vitest";

const durable = vi.fn();
vi.mock("@/utils/frontendLog", () => ({
  frontendDurableInfo: (...args: unknown[]) => durable(...args),
}));

const { logSettingsShown, SETTINGS_LOG_TARGET, SETTINGS_SHOWN_MESSAGE } =
  await import("./settingsShownLog");

describe("logSettingsShown (#6152)", () => {
  beforeEach(() => durable.mockReset());

  it("writes the line the release install smoke waits for to the durable log", () => {
    logSettingsShown();
    expect(durable).toHaveBeenCalledWith("settings", "settings view shown");
    // scripts/internal/release-smoke-scenario.py keys on "[settings] settings view shown".
    expect(`[${SETTINGS_LOG_TARGET}] ${SETTINGS_SHOWN_MESSAGE}`).toBe(
      "[settings] settings view shown"
    );
  });
});
