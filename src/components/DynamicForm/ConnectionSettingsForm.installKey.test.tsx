/**
 * #7076: the SSH connection form offers "Install on server…" for the server
 * its fields describe, and only when the editor asks for it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { TooltipProvider } from "@/components/ui";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

const api = vi.hoisted(() => ({
  readSshPublicKey: vi.fn(),
  sshKeygenDefaults: vi.fn(),
  generateSshKey: vi.fn(),
  validateSshKey: vi.fn(),
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  listSerialPorts: vi.fn(),
  installSshPublicKey: vi.fn(),
  cancelConnecting: vi.fn(),
}));
vi.mock("@/services/api", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));

const KEY_PATH = "/home/u/.ssh/id_new";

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

function render(sshKeyInstall?: { connectionName?: string }) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{
            host: "build.example.com",
            username: "ci",
            authMethod: "key",
            keyPath: KEY_PATH,
            savePassword: false,
          }}
          onChange={() => {}}
          sshKeyInstall={sshKeyInstall}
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

describe("ConnectionSettingsForm: Install on server (#7076)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    api.validateSshKey.mockReset().mockResolvedValue({ status: "valid", message: "" });
    api.installSshPublicKey.mockReset().mockResolvedValue({ kind: "installed" });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is not offered unless the editor asks for it", () => {
    render();
    expect(byTestId("field-keyPath-key-path-install")).toBeNull();
  });

  it("installs for the server the form describes", async () => {
    render({ connectionName: "Build box" });
    await click("field-keyPath-key-path-install");
    expect(byTestId("install-ssh-key-target")!.textContent).toContain("ci@build.example.com");
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    expect(api.installSshPublicKey).toHaveBeenCalledWith(
      expect.objectContaining({
        keyPath: KEY_PATH,
        connectionName: "Build box",
        settings: expect.objectContaining({ host: "build.example.com", username: "ci" }),
      })
    );
    // Already on key auth: nothing to switch.
    expect(byTestId("install-ssh-key-switch")).toBeNull();
  });
});
