/**
 * #8887: "Save credentials" shows only for the SSH auth methods that have a
 * secret to store — Password (the password) and SSH key (its passphrase). SSH
 * agent and Keyboard-interactive have nothing to save, so the switch is hidden
 * there and can no longer open the storage chooser. Uses the real SSH schema
 * the backend sends (the generated built-in types fixture).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

const BUILTIN_TYPES: { typeId: string; schema: SettingsSchema }[] = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../tests/visual/harness/builtinConnectionTypes.json"
    ),
    "utf8"
  )
);

function sshSchema(): SettingsSchema {
  const type = BUILTIN_TYPES.find((t) => t.typeId === "ssh");
  if (!type) throw new Error("no built-in ssh type");
  return type.schema;
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function render(settings: Record<string, unknown>) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionSettingsForm
          schema={sshSchema()}
          settings={{ host: "example.com", username: "me", ...settings }}
          onChange={() => {}}
        />
      </TooltipProvider>
    );
  });
}

describe("SSH 'Save credentials' follows the auth method (#8887)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each(["password", "key"])("shows the switch for %s auth", (authMethod) => {
    render({ authMethod });
    expect(query("field-savePassword")).not.toBeNull();
  });

  it.each(["agent", "keyboard-interactive"])("hides the switch for %s auth", (authMethod) => {
    render({ authMethod });
    expect(query("field-savePassword")).toBeNull();
  });

  it("loads a connection saved with agent auth and the flag on, without the switch", () => {
    render({ authMethod: "agent", savePassword: true });
    expect(query("field-savePassword")).toBeNull();
    expect(query("field-authMethod")).not.toBeNull();
  });
});
