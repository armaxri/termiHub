/**
 * #5186: with credential storage off (None mode) the editor keeps the
 * "Save credentials" row visible — disabled, with the one storage-off line
 * "Passwords aren't saved." and its "Turn on saving…" action (#8294) — instead
 * of silently dropping it. With storage on the row is a normal toggle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { useAppStore } from "@/store/appStore";
import { filterCredentialFields } from "@/utils/schemaDefaults";
import { TooltipProvider } from "@/components/ui";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

let container: HTMLDivElement;
let root: Root;
let lastSettings: Record<string, unknown> = {};

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** Mirrors the SSH schema's authentication group (core `ssh/mod.rs`). */
const SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "authentication",
      label: "Authentication",
      fields: [
        { key: "password", label: "Password", fieldType: { type: "password" }, required: false },
        {
          key: "savePassword",
          label: "Save credentials",
          description: "Store credentials for automatic login",
          helpText: "When enabled, termiHub saves your credentials.",
          fieldType: { type: "boolean" },
          required: false,
          default: false,
        },
      ],
    },
  ],
};

function render(mode: "none" | "os_keychain" | "master_password", settings = {}) {
  act(() => {
    root.render(
      <ConnectionSettingsForm
        schema={filterCredentialFields(SCHEMA, mode)}
        settings={settings}
        onChange={(s) => {
          lastSettings = s;
        }}
        credentialStorageOff={mode === "none"}
      />
    );
  });
}

function openHelp(): string {
  act(() => {
    query("field-savePassword-help")!.click();
  });
  return query("field-savePassword-help-content")?.textContent ?? "";
}

describe("ConnectionSettingsForm credential storage modes (#5186)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    lastSettings = {};
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("keeps the password field in None mode; the disabled switch says why (#5835, #8294)", () => {
    render("none", { savePassword: true });
    const toggle = query("field-savePassword")!;
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // The password field stays beside its save toggle, empty.
    expect((query("field-password") as HTMLInputElement | null)?.value).toBe("");
    // One note, not two: the switch carries the line and action, the
    // password field nothing.
    expect(query("field-savePassword-storage-off")?.textContent).toBe(
      "Passwords aren't saved.Turn on saving…"
    );
    expect(toggle.getAttribute("aria-describedby")).toContain("storage-off");
    expect(query("field-password-not-saved")).toBeNull();
  });

  it("shows only the storage-off line under the switch, not its description (#8323)", () => {
    render("none");
    expect(query("field-savePassword-hint")).toBeNull();
    expect(query("dynamic-field-savePassword")?.textContent).not.toContain(
      "Store credentials for automatic login"
    );
    const toggle = query("field-savePassword")!;
    expect(toggle.getAttribute("aria-describedby")).not.toContain("description");
  });

  it("keeps the switch's description once storage is on (#8323)", () => {
    render("os_keychain");
    expect(query("field-savePassword-hint")?.textContent).toBe(
      "Store credentials for automatic login"
    );
  });

  it("draws Turn on saving… as the shared link action (#8323)", () => {
    render("none");
    const action = query("field-savePassword-enable-storage")!;
    expect(action.classList.contains("ui-btn--link")).toBe(true);
    expect(action.classList.contains("ui-btn--ghost")).toBe(false);
  });

  it("opens Settings ▸ Passwords from Turn on saving…", () => {
    render("none");
    act(() => {
      query("field-savePassword-enable-storage")!.click();
    });
    expect(useAppStore.getState().pendingSettingsCategory).toBe("security");
  });

  it("says it under the password field when no save switch is shown", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={filterCredentialFields(SCHEMA, "none")}
          settings={{}}
          onChange={() => {}}
          credentialStorageOff
          hiddenFieldKeys={["savePassword"]}
        />
      );
    });
    expect(query("field-password-not-saved")?.textContent).toContain(
      "Passwords aren't saved. This one is used only for Test and this connect."
    );
    expect(query("field-password-turn-on-saving")?.textContent).toBe("Turn on saving…");
  });

  it("keeps the save row's own note when no password field is shown", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={filterCredentialFields(SCHEMA, "none")}
          settings={{}}
          onChange={() => {}}
          credentialStorageOff
          hiddenFieldKeys={["password"]}
        />
      );
    });
    expect(query("field-password-not-saved")).toBeNull();
    expect(query("field-savePassword-storage-off")?.textContent).toBe(
      "Passwords aren't saved.Turn on saving…"
    );
    expect(query("field-savePassword-enable-storage")?.textContent).toBe("Turn on saving…");
  });

  it("says nothing about saving once storage is on", () => {
    render("os_keychain");
    expect(query("field-password-not-saved")).toBeNull();
  });

  it("does not rewrite the stored save flag while storage is off", () => {
    render("none", { savePassword: true });
    expect(lastSettings.savePassword).not.toBe(false);
  });

  it("says storage is off in the None-mode help", () => {
    render("none");
    const help = openHelp();
    expect(help).toContain("Passwords aren't saved.");
    expect(help).not.toMatch(/master password/i);
  });

  it("names the OS keychain in OS Keychain mode, with no enable action", () => {
    render("os_keychain");
    expect(query("field-savePassword")!.hasAttribute("disabled")).toBe(false);
    expect(query("field-savePassword-enable-storage")).toBeNull();
    const help = openHelp();
    expect(help).toContain("Secret Service keyring");
    expect(help).not.toMatch(/master password/i);
  });

  it("explains the master-password vault in Master Password mode", () => {
    render("master_password");
    expect(query("field-savePassword-enable-storage")).toBeNull();
    expect(openHelp()).toContain("master password");
  });
});

/** The built-in types' real schemas, as the backend sends them. */
const BUILTIN_TYPES: { typeId: string; schema: SettingsSchema }[] = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../tests/visual/harness/builtinConnectionTypes.json"
    ),
    "utf8"
  )
);

function builtinSchema(typeId: string): SettingsSchema {
  const type = BUILTIN_TYPES.find((t) => t.typeId === typeId);
  if (!type) throw new Error(`no built-in type ${typeId}`);
  return type.schema;
}

describe("one storage-off state for every type and auth method (#8294)", () => {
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

  const CASES: { name: string; typeId: string; settings: Record<string, unknown> }[] = [
    { name: "SSH with a password", typeId: "ssh", settings: { authMethod: "password" } },
    { name: "SSH with a key", typeId: "ssh", settings: { authMethod: "key" } },
    { name: "Telnet with a password", typeId: "telnet", settings: { authMethod: "password" } },
    { name: "VNC", typeId: "vnc", settings: {} },
    { name: "RDP", typeId: "rdp", settings: {} },
    { name: "FTP", typeId: "ftp", settings: { anonymous: false } },
  ];

  for (const { name, typeId, settings } of CASES) {
    it(`${name}: a disabled switch with the one line and action`, () => {
      act(() => {
        root.render(
          <TooltipProvider delayDuration={0}>
            <ConnectionSettingsForm
              schema={filterCredentialFields(builtinSchema(typeId), "none")}
              settings={{ ...settings, savePassword: true }}
              onChange={() => {}}
              credentialStorageOff
            />
          </TooltipProvider>
        );
      });
      const toggle = query("field-savePassword")!;
      expect(toggle.hasAttribute("disabled")).toBe(true);
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(query("field-savePassword-storage-off")?.textContent).toBe(
        "Passwords aren't saved.Turn on saving…"
      );
      // Said once: never again under the password field.
      expect(query("field-password-not-saved")).toBeNull();
      expect(document.body.textContent).not.toContain("Credential storage is off");
      expect(document.body.textContent).not.toContain("Enable credential storage");
    });
  }
});
