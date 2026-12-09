import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider } from "@/components/ui";
import { byTestId } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { SshKeyActions } from "./SshKeyActions";

const api = vi.hoisted(() => ({
  readSshPublicKey: vi.fn(),
  sshKeygenDefaults: vi.fn(),
  generateSshKey: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const P = "field-keyPath";
let container: HTMLDivElement;
let root: Root;
let onKeyPathChange: ReturnType<typeof vi.fn<(path: string) => void>>;

function render(keyPath: string) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SshKeyActions keyPath={keyPath} onKeyPathChange={onKeyPathChange} testIdPrefix={P} />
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

  it("disables Copy public key until a key is chosen", () => {
    render("");
    expect((byTestId(`${P}-key-path-copy-public`) as HTMLButtonElement).disabled).toBe(true);
    expect((byTestId(`${P}-key-path-generate`) as HTMLButtonElement).disabled).toBe(false);
  });

  it("copies the key's public half and confirms in place", async () => {
    api.readSshPublicKey.mockResolvedValue("ssh-ed25519 AAAA me@box");
    render("~/.ssh/id_ed25519");
    await click(`${P}-key-path-copy-public`);
    expect(api.readSshPublicKey).toHaveBeenCalledWith("~/.ssh/id_ed25519");
    expect(writeClipboard).toHaveBeenCalledWith("ssh-ed25519 AAAA me@box");
    const status = byTestId(`${P}-key-path-copy-status`);
    expect(status?.getAttribute("data-kind")).toBe("success");
    expect(status?.textContent).toContain("Public key copied");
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
});
