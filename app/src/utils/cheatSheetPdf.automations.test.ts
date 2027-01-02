/** The cheat sheet lists automation hotkeys in one last group (#9776). */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import { buildCheatSheetHtml } from "./cheatSheetPdf";

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  saveExportFile: vi.fn(),
}));

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

function automation(id: string, name: string, binding?: string): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [],
    triggers: binding === undefined ? [] : [{ kind: "hotkey", binding }],
    createdAt: "",
    updatedAt: "",
  };
}

const automations = [
  automation("n", "Restart <nginx>", "Shift+Alt+Cmd+K"),
  automation("m", "Manual only"),
];

afterEach(() => vi.restoreAllMocks());

describe("buildCheatSheetHtml automations (#9776)", () => {
  it("ends with an Automations group in the running platform's words", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    const html = buildCheatSheetHtml("current", { automations });
    const groups = [...html.matchAll(/<h3>([^<]*)<\/h3>/g)].map((m) => m[1]);
    expect(groups[groups.length - 1]).toBe("Automations");
    expect(html).toContain("Restart &lt;nginx&gt;");
    expect(html).toContain("<kbd>Option+Shift+Cmd+K</kbd>");
    expect(html).not.toContain("Shift+Alt+Cmd+K");
    expect(html).not.toContain("Manual only");
  });

  it("writes each platform's words in the all-platforms sheet", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    const html = buildCheatSheetHtml("all", { automations });
    expect(html).toContain("<kbd>Shift+Alt+Win+K</kbd>");
    expect(html).toContain("<kbd>Option+Shift+Cmd+K</kbd>");
  });

  it("has no Automations group without a hotkey", () => {
    expect(buildCheatSheetHtml("current", { automations: [automations[1]] })).not.toContain(
      "<h3>Automations</h3>"
    );
    expect(buildCheatSheetHtml()).not.toContain("<h3>Automations</h3>");
  });
});
