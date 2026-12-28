import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildCheatSheetHtml, exportCheatSheet } from "./cheatSheetPdf";
import {
  setOverride,
  clearOverrides,
  getDefaultBindings,
  RELEASE_CHORD_ACTION,
} from "@/services/keybindings";
import { unsetShortcutCount } from "@/components/KeyboardShortcuts/shortcutListModel";

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }));

beforeEach(async () => {
  clearOverrides();
  const { writeTextFile } = await import("@tauri-apps/plugin-fs");
  const { save } = await import("@tauri-apps/plugin-dialog");
  vi.mocked(writeTextFile).mockResolvedValue(undefined);
  vi.mocked(save).mockResolvedValue("/chosen/termihub-shortcuts.html");
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("buildCheatSheetHtml", () => {
  it("includes all category headings", () => {
    const html = buildCheatSheetHtml();
    expect(html).toContain("General");
    expect(html).toContain("Clipboard");
    expect(html).toContain("Terminal");
    // The one sentence-case label map of every shortcut list (#9774).
    expect(html).toContain("<h3>Navigation / split</h3>");
    expect(html).toContain("<h3>Tab groups</h3>");
    expect(html).not.toContain("Tab Groups");
  });

  it("includes known shortcut labels", () => {
    const html = buildCheatSheetHtml();
    expect(html).toContain("Toggle sidebar");
    expect(html).toContain("New terminal");
  });

  it("marks a changed shortcut with the word Changed, no dagger or native title (#9774)", () => {
    setOverride("toggle-sidebar", { key: "b", ctrl: true, shift: true });
    const html = buildCheatSheetHtml();
    expect(html).toMatch(/Toggle sidebar <span class="changed">Changed<\/span>/);
    expect(html).not.toContain("&dagger;");
    expect(html).not.toMatch(/\stitle=/);
  });

  it("says nothing about changes when no shortcut is changed", () => {
    const html = buildCheatSheetHtml();
    expect(html).not.toContain('class="changed"');
  });

  it("lists an action once, its second key inline and its scope hint (#9774)", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
    );
    const html = buildCheatSheetHtml();
    // "Show keyboard shortcuts" has F1 and Ctrl+F1: one row, not two.
    expect(html.match(/>Show keyboard shortcuts</g)).toHaveLength(1);
    expect(html).toMatch(/<kbd>F1<\/kbd> <kbd>Ctrl\+F1<\/kbd> <span class="note">in terminals/);
    expect(html).toContain('<span class="scope">Terminal tabs</span>');
    vi.restoreAllMocks();
  });

  it("lists only actions with a key, and never Not set in a key cap (#8538, #9775)", () => {
    const html = buildCheatSheetHtml();
    expect(html).not.toContain("<kbd>Not set");
    expect(html).not.toContain("Not set");
    expect(html).not.toContain("New connection…");
    expect(html).toContain("Toggle sidebar");
  });

  it("ends with one line counting the actions with no key (#9775)", () => {
    const count = unsetShortcutCount(getDefaultBindings());
    const html = buildCheatSheetHtml();
    expect(html).toContain(
      `<p class="unset-note">${count} actions have no key. Set one in Settings ▸ Keyboard</p>`
    );
  });

  it("lists an action bound on the other platform only, Not set as plain text", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
    );
    // A key on this platform only: the other column reads Not set, no key cap.
    setOverride("new-connection", { key: "y", ctrl: true, shift: true });
    const html = buildCheatSheetHtml("all");
    expect(html).toContain("New connection…");
    expect(html).toContain('<span class="unset">Not set</span>');
    expect(html).not.toContain("<kbd>Not set");
    vi.restoreAllMocks();
  });

  it("files the new commands under Connections, Network tools and Help (#9775)", () => {
    setOverride("new-connection", { key: "y", ctrl: true, shift: true });
    setOverride("network-tool-ping", { key: "u", ctrl: true, shift: true });
    setOverride("about", { key: "i", ctrl: true, shift: true });
    const html = buildCheatSheetHtml();
    expect(html).toContain("<h3>Connections</h3>");
    expect(html).toContain("<h3>Network tools</h3>");
    expect(html).toContain("<h3>Help</h3>");
  });

  it("produces valid HTML with doctype", () => {
    const html = buildCheatSheetHtml();
    expect(html).toMatch(/^<!DOCTYPE html>/i);
    expect(html).toContain("</html>");
  });
});

describe("buildCheatSheetHtml platforms (#4711)", () => {
  const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
  const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists only the running platform's bindings by default (macOS)", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    const html = buildCheatSheetHtml();
    expect(html).toContain("<kbd>Cmd+B</kbd>");
    expect(html).not.toContain("<kbd>Ctrl+Shift+B</kbd>");
    expect(html).not.toContain("Win / Linux");
  });

  it("lists only the running platform's bindings by default (Windows)", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    const html = buildCheatSheetHtml("current");
    expect(html).toContain("<kbd>Ctrl+Shift+B</kbd>");
    expect(html).not.toContain("<kbd>Cmd+B</kbd>");
  });

  it("lists both platforms with column headers when asked for all", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    const html = buildCheatSheetHtml("all");
    expect(html).toContain("Win / Linux");
    expect(html).toContain("macOS");
    expect(html).toContain("<kbd>Ctrl+Shift+B</kbd>");
    expect(html).toContain("<kbd>Cmd+B</kbd>");
  });

  it("applies an override to the running platform's column only", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    setOverride("toggle-sidebar", { key: "j", ctrl: true, alt: true });
    const html = buildCheatSheetHtml("all");
    expect(html).toContain("<kbd>Ctrl+Alt+J</kbd>");
    expect(html).not.toContain("<kbd>Ctrl+Shift+B</kbd>");
    expect(html).toContain("<kbd>Cmd+B</kbd>");
  });
});

describe("exportCheatSheet", () => {
  it("opens a save dialog with the correct default filename", async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    await exportCheatSheet();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "termihub-shortcuts.html" })
    );
  });

  it("writes the cheat sheet HTML to the chosen path", async () => {
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    await exportCheatSheet();
    expect(writeTextFile).toHaveBeenCalledWith(
      "/chosen/termihub-shortcuts.html",
      expect.stringContaining("termiHub")
    );
  });

  it("writes the all-platforms sheet when asked (#4711)", async () => {
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    await exportCheatSheet("all");
    expect(writeTextFile).toHaveBeenCalledWith(
      "/chosen/termihub-shortcuts.html",
      expect.stringContaining("Win / Linux")
    );
  });

  it("does nothing when the save dialog is cancelled", async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    vi.mocked(save).mockResolvedValue(null);
    await exportCheatSheet();
    expect(writeTextFile).not.toHaveBeenCalled();
  });
});

describe("buildCheatSheetHtml experimental gate (#5403)", () => {
  it("omits the Remote Desktop group while experimental features are off", () => {
    for (const html of [
      buildCheatSheetHtml(),
      buildCheatSheetHtml("all", { experimental: false }),
    ]) {
      expect(html).not.toContain("<h3>Remote desktop</h3>");
      expect(html).not.toContain("Release remote desktop keyboard");
      expect(html).toContain("<h3>General</h3>");
    }
  });

  it("includes the Remote Desktop group while experimental features are on", () => {
    const html = buildCheatSheetHtml("current", { experimental: true });
    expect(html).toContain("<h3>Remote desktop</h3>");
    expect(html).toContain("Release remote desktop keyboard");
  });

  it("passes the gate through when exporting", async () => {
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    await exportCheatSheet("current", { experimental: true });
    expect(vi.mocked(writeTextFile).mock.calls[0][1]).toContain("<h3>Remote desktop</h3>");
    vi.mocked(writeTextFile).mockClear();
    await exportCheatSheet();
    expect(vi.mocked(writeTextFile).mock.calls[0][1]).not.toContain("<h3>Remote desktop</h3>");
  });

  it("keeps a Remote Desktop override stored while the group is hidden", () => {
    setOverride(RELEASE_CHORD_ACTION, { key: "", ctrl: true, alt: true });
    expect(buildCheatSheetHtml()).not.toContain("Release remote desktop keyboard");
    expect(buildCheatSheetHtml("current", { experimental: true })).toContain(
      "Release remote desktop keyboard"
    );
  });
});
