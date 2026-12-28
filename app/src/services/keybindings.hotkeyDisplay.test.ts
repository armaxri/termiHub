/**
 * An automation's hotkey is stored as `serializeCombo` writes it and shown as
 * every other key is (#9776): one formatter for both.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatHotkeyForDisplay, parseBinding, serializeBinding } from "./keybindings";

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";

afterEach(() => vi.restoreAllMocks());

describe("formatHotkeyForDisplay (#9776)", () => {
  it("writes a macOS hotkey in the Mac order, with Option", () => {
    expect(formatHotkeyForDisplay("Shift+Alt+Cmd+K", true)).toBe("Option+Shift+Cmd+K");
    expect(formatHotkeyForDisplay("Ctrl+Shift+Alt+Cmd+F9", true)).toBe("Ctrl+Option+Shift+Cmd+F9");
  });

  it("never says Cmd on Windows or Linux", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    expect(formatHotkeyForDisplay("Ctrl+Cmd+K", false)).toBe("Ctrl+Win+K");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(LINUX_UA);
    expect(formatHotkeyForDisplay("Ctrl+Cmd+K", false)).toBe("Ctrl+Super+K");
  });

  it("follows the running platform by default", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    expect(formatHotkeyForDisplay("Shift+Alt+Cmd+K")).toBe("Option+Shift+Cmd+K");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    expect(formatHotkeyForDisplay("Shift+Alt+Cmd+K")).toBe("Shift+Alt+Win+K");
  });

  it("joins a chord's steps as every other key does, and keeps no key empty", () => {
    expect(formatHotkeyForDisplay("Ctrl+K Ctrl+S", false)).toBe("Ctrl+K, then Ctrl+S");
    expect(formatHotkeyForDisplay("", true)).toBe("");
    expect(formatHotkeyForDisplay("  ", true)).toBe("");
  });

  it("leaves the stored text as it was", () => {
    const stored = "Shift+Alt+Cmd+K";
    formatHotkeyForDisplay(stored, true);
    expect(serializeBinding(parseBinding(stored))).toBe(stored);
  });
});
