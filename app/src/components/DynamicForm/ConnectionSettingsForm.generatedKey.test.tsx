/**
 * #7075: "Generate new key…" in the connection form hands the new key's
 * passphrase to the editor, and the dialog's opt-in ticks the connection's
 * "Save credentials" box, so the passphrase is saved under #6963's rule.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { TooltipProvider } from "@/components/ui";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";
import type { GeneratedKeyPassphrase } from "./generatedKeyPassphrase";

const api = vi.hoisted(() => ({
  readSshPublicKey: vi.fn(),
  sshKeygenDefaults: vi.fn(),
  generateSshKey: vi.fn(),
  validateSshKey: vi.fn(),
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  listSerialPorts: vi.fn(),
}));
vi.mock("@/services/api", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));

const KEY_PATH = "/home/u/.ssh/id_new";
// A test value only, never a real secret.
const PASSPHRASE = "test-only-passphrase";

/** The SSH schema's key-auth fields (core `ssh/mod.rs`). */
const SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "authentication",
      label: "Authentication",
      fields: [
        {
          key: "authMethod",
          label: "Auth method",
          fieldType: {
            type: "select",
            options: [
              { value: "password", label: "Password" },
              { value: "key", label: "Key" },
            ],
          },
          required: false,
        },
        {
          key: "keyPath",
          label: "Key path",
          fieldType: { type: "filePath", kind: "file" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "key" },
        },
        {
          key: "savePassword",
          label: "Save credentials",
          fieldType: { type: "boolean" },
          required: false,
          default: false,
        },
      ],
    },
  ],
} as unknown as SettingsSchema;

let container: HTMLDivElement;
let root: Root;
let lastSettings: Record<string, unknown>;
let handedOver: ReturnType<typeof vi.fn<(key: GeneratedKeyPassphrase) => void>>;

function render(storageOff = false) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ authMethod: "key", keyPath: "", savePassword: false }}
          onChange={(s) => {
            lastSettings = s;
          }}
          credentialStorageOff={storageOff}
          onGeneratedKeyPassphrase={handedOver}
        />
      </TooltipProvider>
    );
  });
}

async function click(testId: string) {
  await act(async () => {
    byTestId(testId)!.click();
  });
  await flushAsync();
}

async function generateWithPassphrase() {
  await click("field-keyPath-key-path-generate");
  typeInto("generate-ssh-key-passphrase", PASSPHRASE);
  typeInto("generate-ssh-key-confirm", PASSPHRASE);
  await click("generate-ssh-key-submit");
}

describe("ConnectionSettingsForm — generated key passphrase (#7075)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    lastSettings = {};
    handedOver = vi.fn<(key: GeneratedKeyPassphrase) => void>();
    api.sshKeygenDefaults.mockReset().mockResolvedValue({ path: KEY_PATH, comment: "me@box" });
    api.generateSshKey.mockReset().mockResolvedValue({
      privateKeyPath: KEY_PATH,
      publicKeyPath: `${KEY_PATH}.pub`,
      publicKey: "ssh-ed25519 AAAA me@box",
      fingerprint: "SHA256:x",
    });
    api.validateSshKey.mockResolvedValue(null);
    api.getHomeDir.mockResolvedValue("/home/u");
    api.localListDir.mockResolvedValue([]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("fills Key path and hands the passphrase to the editor", async () => {
    render();
    await generateWithPassphrase();
    expect(lastSettings.keyPath).toBe(KEY_PATH);
    expect(handedOver).toHaveBeenCalledWith({ keyPath: KEY_PATH, passphrase: PASSPHRASE });
    // The passphrase never becomes a form value, so it is never persisted as one.
    expect(JSON.stringify(lastSettings)).not.toContain(PASSPHRASE);
  });

  it("the opt-in ticks Save credentials and the note follows", async () => {
    render();
    await generateWithPassphrase();
    expect(byTestId("generate-ssh-key-passphrase-note")!.textContent).toContain("not saved");
    await click("generate-ssh-key-save-passphrase");
    expect(lastSettings.savePassword).toBe(true);
    expect(byTestId("generate-ssh-key-passphrase-note")!.textContent).toContain(
      "saved with this connection"
    );
  });

  it("offers no opt-in while credential storage is off", async () => {
    render(true);
    await generateWithPassphrase();
    expect(byTestId("generate-ssh-key-passphrase-note")!.textContent).toContain("not saved");
    expect(byTestId("generate-ssh-key-save-passphrase")).toBeNull();
  });
});
