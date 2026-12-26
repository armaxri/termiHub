import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider } from "@/components/ui";
import { byTestId } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { t } from "@/i18n/catalog";
import { offReasonOf } from "@/test/offReason";
import { SshKeyActions } from "./SshKeyActions";
import { SshKeyInstallContext, type SshKeyInstallTarget } from "./sshKeyInstall";

const api = vi.hoisted(() => ({
  readSshPublicKey: vi.fn(),
  sshKeygenDefaults: vi.fn(),
  generateSshKey: vi.fn(),
  installSshPublicKey: vi.fn(),
  cancelConnecting: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const P = "field-keyPath";
const KEY_ACTIONS_OFF_REASON =
  "Pick a key file or generate a new one to copy or install its public key.";
let container: HTMLDivElement;
let root: Root;
let onKeyPathChange: ReturnType<typeof vi.fn<(path: string) => void>>;

function render(keyPath: string, installTarget: SshKeyInstallTarget | null = null) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SshKeyInstallContext.Provider value={installTarget}>
          <SshKeyActions keyPath={keyPath} onKeyPathChange={onKeyPathChange} testIdPrefix={P} />
        </SshKeyInstallContext.Provider>
      </TooltipProvider>
    );
  });
}

const TARGET: SshKeyInstallTarget = {
  settings: { host: "h", username: "ci", authMethod: "key" },
};

async function click(testId: string) {
  await act(async () => {
    byTestId(testId)!.click();
  });
  await flushAsync();
}

describe("SshKeyActions (#6967)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onKeyPathChange = vi.fn<(path: string) => void>();
    api.readSshPublicKey.mockReset();
    api.sshKeygenDefaults.mockReset().mockResolvedValue({ path: "/k/id_new", comment: "me@box" });
    api.generateSshKey.mockReset().mockResolvedValue({
      privateKeyPath: "/k/id_new",
      publicKeyPath: "/k/id_new.pub",
      publicKey: "ssh-ed25519 AAAA me@box",
      fingerprint: "SHA256:x",
    });
    vi.mocked(writeClipboard).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("turns Copy public key off with a reason until a key is chosen (#9319)", () => {
    render("");
    const copy = byTestId(`${P}-key-path-copy-public`) as HTMLButtonElement;
    expect(copy.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(copy)).toBe(KEY_ACTIONS_OFF_REASON);
    expect(byTestId(`${P}-key-path-generate`)!.hasAttribute("aria-disabled")).toBe(false);
    expect(offReasonOf(byTestId(`${P}-key-path-generate`))).toBeNull();
    // Shown once, under the row, not in a tooltip.
    expect(byTestId(`${P}-key-path-actions-reason`)?.textContent).toBe(KEY_ACTIONS_OFF_REASON);

    render("~/.ssh/id_ed25519");
    expect(offReasonOf(byTestId(`${P}-key-path-copy-public`))).toBeNull();
    expect(byTestId(`${P}-key-path-actions-reason`)).toBeNull();
  });

  it("ties one reason line to both Copy and Install while Key path is empty (#9319)", () => {
    render("", TARGET);
    const copy = byTestId(`${P}-key-path-copy-public`);
    const install = byTestId(`${P}-key-path-install`);
    expect(offReasonOf(copy)).toBe(KEY_ACTIONS_OFF_REASON);
    expect(offReasonOf(install)).toBe(KEY_ACTIONS_OFF_REASON);
    expect(copy!.getAttribute("aria-describedby")).toBe(install!.getAttribute("aria-describedby"));
    expect(document.querySelectorAll(`[data-testid="${P}-key-path-actions-reason"]`)).toHaveLength(
      1
    );
  });

  it("copies the key's public half and confirms in place", async () => {
    api.readSshPublicKey.mockResolvedValue("ssh-ed25519 AAAA me@box");
    render("~/.ssh/id_ed25519");
    await click(`${P}-key-path-copy-public`);
    expect(api.readSshPublicKey).toHaveBeenCalledWith("~/.ssh/id_ed25519");
    expect(writeClipboard).toHaveBeenCalledWith("ssh-ed25519 AAAA me@box");
    const status = byTestId(`${P}-key-path-copy-status`);
    expect(status?.getAttribute("data-kind")).toBe("success");
    expect(status?.textContent).toContain(t("connection.publicKey.copied"));
  });

  it("shows why the public key could not be read and copies nothing", async () => {
    api.readSshPublicKey.mockRejectedValue(
      "This key is protected by a passphrase and has no id_x.pub file next to it, so its public key cannot be read."
    );
    render("/k/id_x");
    await click(`${P}-key-path-copy-public`);
    expect(writeClipboard).not.toHaveBeenCalled();
    const status = byTestId(`${P}-key-path-copy-status`);
    expect(status?.getAttribute("data-kind")).toBe("error");
    // The one failure wording (#8650), then the reason.
    expect(status?.textContent).toContain(t("connection.publicKey.copyFailed"));
    expect(status?.textContent).toContain("passphrase");
  });

  it("clears the copy result when the key path changes", async () => {
    api.readSshPublicKey.mockResolvedValue("ssh-ed25519 AAAA");
    render("/k/a");
    await click(`${P}-key-path-copy-public`);
    expect(byTestId(`${P}-key-path-copy-status`)).not.toBeNull();
    render("/k/b");
    expect(byTestId(`${P}-key-path-copy-status`)).toBeNull();
  });

  it("fills Key path with a generated key", async () => {
    render("");
    await click(`${P}-key-path-generate`);
    expect(byTestId("generate-ssh-key-title")).not.toBeNull();
    await click("generate-ssh-key-submit");
    expect(onKeyPathChange).toHaveBeenCalledWith("/k/id_new");
  });

  it("offers Install on server only inside an SSH connection form (#7076)", () => {
    render("/k/a");
    expect(byTestId(`${P}-key-path-install`)).toBeNull();
    render("", TARGET);
    expect(byTestId(`${P}-key-path-install`)!.getAttribute("aria-disabled")).toBe("true");
    render("/k/a", TARGET);
    expect(byTestId(`${P}-key-path-install`)!.hasAttribute("aria-disabled")).toBe(false);
  });

  it("opens the install dialog for the chosen key (#7076)", async () => {
    render("/k/a", TARGET);
    await click(`${P}-key-path-install`);
    expect(byTestId("install-ssh-key-title")).not.toBeNull();
    expect(byTestId("install-ssh-key-target")!.textContent).toContain("/k/a");
  });

  it("goes from a generated key straight to Install on server (#7076)", async () => {
    render("", TARGET);
    await click(`${P}-key-path-generate`);
    await click("generate-ssh-key-submit");
    expect(byTestId("generate-ssh-key-next")!.textContent).toContain("Install on server");
    render("/k/id_new", TARGET);
    await click("generate-ssh-key-install");
    expect(byTestId("generate-ssh-key-title")).toBeNull();
    expect(byTestId("install-ssh-key-target")!.textContent).toContain("/k/id_new");
  });

  it("keeps the generated key's manual hint without a server (#7076)", async () => {
    render("");
    await click(`${P}-key-path-generate`);
    await click("generate-ssh-key-submit");
    expect(byTestId("generate-ssh-key-install")).toBeNull();
    expect(byTestId("generate-ssh-key-next")!.textContent).toContain("authorized_keys");
  });
});
