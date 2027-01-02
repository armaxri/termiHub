/**
 * The RDP and VNC editors' Display choices (#9448): Scale mode, Resolution and
 * Monitors explain each option with the shared choice help (a one-line
 * summary per option, "More about …" for the picked one) instead of a
 * paragraph, say "tab" throughout, and a Dynamic resolution that Scale mode
 * will never let resize says so under Resolution, with a one-click Switch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SettingsField, SettingsSchema } from "@/types/schema";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

/** The desktop registry's own schemas, as the visual harness ships them. */
const BUILTIN_TYPES: { typeId: string; schema: SettingsSchema }[] = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../tests/visual/harness/builtinConnectionTypes.json"
    ),
    "utf8"
  )
);
const schemaOf = (typeId: string) => BUILTIN_TYPES.find((type) => type.typeId === typeId)!.schema;
const fieldOf = (typeId: string, key: string): SettingsField =>
  schemaOf(typeId)
    .groups.flatMap((g) => g.fields)
    .find((f) => f.key === key)!;

let container: HTMLDivElement;
let root: Root;
let lastSettings: Record<string, unknown> = {};

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function renderForm(typeId: string, settings: Record<string, unknown>) {
  lastSettings = { ...settings };
  act(() => {
    root.render(
      <ConnectionSettingsForm
        schema={schemaOf(typeId)}
        settings={settings}
        onChange={(s) => {
          lastSettings = s;
        }}
      />
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("remote desktop Display choices (#9448)", () => {
  it.each(["rdp", "vnc"])("%s: each Display choice has a one-line description", (typeId) => {
    expect(fieldOf(typeId, "scaleMode").description).toBe("How the remote desktop fits this tab");
    expect(fieldOf(typeId, "resolutionMode").description).toBe("Size of the remote desktop");
    expect(fieldOf(typeId, "monitors").description).toBe(
      "How many monitors the remote desktop gets"
    );
  });

  it.each(["rdp", "vnc"])("%s: says tab, never window or framebuffer", (typeId) => {
    for (const key of ["scaleMode", "resolutionMode", "monitors"]) {
      const field = fieldOf(typeId, key);
      const text = JSON.stringify(field);
      expect(text).not.toMatch(/window|framebuffer/i);
    }
    const labels = (key: string) => {
      const type = fieldOf(typeId, key).fieldType;
      return type.type === "select" ? type.options.map((o) => o.label) : [];
    };
    expect(labels("scaleMode")).toEqual(["Fit to tab", "1:1 pixel", "Resize remote to tab"]);
    expect(labels("resolutionMode")).toContain("Dynamic (follow tab)");
  });

  it("explains the picked Scale mode, Resolution and Monitors with choice help", () => {
    renderForm("vnc", {
      host: "h",
      scaleMode: "match",
      resolutionMode: "fixed",
      monitors: "all",
    });
    expect(query("field-scaleMode-choice")?.textContent).toBe(
      "The remote desktop takes this tab's size and follows it."
    );
    expect(query("field-resolutionMode-choice")?.textContent).toBe(
      "Always the width and height below."
    );
    expect(query("field-monitors-choice")?.textContent).toBe(
      "One remote monitor per display of this computer."
    );
    expect(query("field-resolutionMode-choice-about")?.textContent).toContain("More about");
  });

  it("flags a Dynamic resolution that Fit to tab never resizes, and Switch fixes it", () => {
    renderForm("rdp", { host: "h", resolutionMode: "dynamic", scaleMode: "fit" });
    const note = query("field-resolutionMode-scale-note");
    expect(note?.textContent).toContain("Resizes only with Scale mode “Resize remote to tab”.");
    const switchButton = query("field-resolutionMode-scale-switch") as HTMLButtonElement;
    expect(switchButton.textContent).toBe("Switch");
    act(() => switchButton.click());
    expect(lastSettings.scaleMode).toBe("match");
    expect(query("field-resolutionMode-scale-note")).toBeNull();
  });

  it("shows no note when the pair agrees or the resolution does not follow the tab", () => {
    renderForm("rdp", { host: "h", resolutionMode: "dynamic", scaleMode: "match" });
    expect(query("field-resolutionMode-scale-note")).toBeNull();
    renderForm("rdp", { host: "h", resolutionMode: "fixed", scaleMode: "fit" });
    expect(query("field-resolutionMode-scale-note")).toBeNull();
    renderForm("vnc", { host: "h", scaleMode: "fit" }); // VNC defaults to Server default
    expect(query("field-resolutionMode-scale-note")).toBeNull();
    // A multi-monitor session keeps its layout size whatever the scale mode.
    renderForm("rdp", { host: "h", resolutionMode: "dynamic", scaleMode: "fit", monitors: "all" });
    expect(query("field-resolutionMode-scale-note")).toBeNull();
  });
});
