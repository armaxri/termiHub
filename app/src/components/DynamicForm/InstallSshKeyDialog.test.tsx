import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider } from "@/components/ui";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { t } from "@/i18n/catalog";
import { InstallSshKeyDialog } from "./InstallSshKeyDialog";
import type { SshKeyInstallTarget } from "./sshKeyInstall";

const api = vi.hoisted(() => ({
  installSshPublicKey: vi.fn(),
  readSshPublicKey: vi.fn(),
  cancelConnecting: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const SETTINGS = {
  host: "build.example.com",
  port: 22,
  username: "ci",
  authMethod: "key",
  keyPath: "~/.ssh/id_ed25519_termihub",
};

let container: HTMLDivElement;
let root: Root;
let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;

function render(target: SshKeyInstallTarget, open = true) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <InstallSshKeyDialog
          open={open}
          onOpenChange={onOpenChange}
          keyPath="~/.ssh/id_ed25519_termihub"
          target={target}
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

describe("InstallSshKeyDialog (#7076)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onOpenChange = vi.fn<(open: boolean) => void>();
    api.installSshPublicKey.mockReset().mockResolvedValue({ kind: "installed" });
    api.readSshPublicKey.mockReset().mockResolvedValue("ssh-ed25519 AAAA me@box");
    api.cancelConnecting.mockReset().mockResolvedValue(true);
    vi.mocked(writeClipboard).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the server and needs a password before it installs", () => {
    render({ settings: { ...SETTINGS, port: 2222, proxyJump: [{ host: "b" }] } });
    const target = byTestId("install-ssh-key-target")!.textContent;
    expect(target).toContain("ci@build.example.com:2222");
    expect(target).toContain("through 1 jump host");
    expect((byTestId("install-ssh-key-submit") as HTMLButtonElement).disabled).toBe(true);
    typeInto("install-ssh-key-password", "pw");
    expect((byTestId("install-ssh-key-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("installs with the typed password and reports it in place", async () => {
    render({ settings: SETTINGS, connectionName: "Build box" });
    typeInto("install-ssh-key-password", "s3cret");
    await click("install-ssh-key-submit");
    expect(api.installSshPublicKey).toHaveBeenCalledTimes(1);
    const request = api.installSshPublicKey.mock.calls[0][0];
    expect(request).toMatchObject({
      settings: SETTINGS,
      keyPath: "~/.ssh/id_ed25519_termihub",
      password: "s3cret",
      connectionName: "Build box",
    });
    expect(request.connectId).toMatch(/^install-key:/);
    const outcome = byTestId("install-ssh-key-outcome")!;
    expect(outcome.getAttribute("data-kind")).toBe("success");
    expect(outcome.textContent).toContain("Installed for ci@build.example.com.");
    expect(byTestId("install-ssh-key-next")!.textContent).toContain("Save and connect");
    expect(byTestId("install-ssh-key-switch")).toBeNull();
  });

  it("says when the key was already there", async () => {
    api.installSshPublicKey.mockResolvedValue({ kind: "alreadyInstalled" });
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    const outcome = byTestId("install-ssh-key-outcome")!;
    expect(outcome.getAttribute("data-kind")).toBe("info");
    expect(outcome.textContent).toContain("already installed");
  });

  it("keeps the prompt open on a rejected password", async () => {
    api.installSshPublicKey.mockRejectedValue({
      code: "auth_failed",
      message: "Authentication failed",
      details: null,
    });
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "wrong");
    await click("install-ssh-key-submit");
    expect(byTestId("install-ssh-key-result")).toBeNull();
    expect(document.body.textContent).toContain("The server rejected the password");
  });

  it("shows a connect failure's reason", async () => {
    api.installSshPublicKey.mockRejectedValue({
      code: "unreachable",
      message: "Connection failed: connection refused",
      details: null,
    });
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    expect(byTestId("install-ssh-key-error")!.textContent).toContain("connection refused");
  });

  it("shows the server's reason when the install fails", async () => {
    api.installSshPublicKey.mockResolvedValue({
      kind: "failed",
      reason: "~/.ssh could not be created on the server. Permission denied",
    });
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    const outcome = byTestId("install-ssh-key-outcome")!;
    expect(outcome.getAttribute("data-kind")).toBe("error");
    expect(outcome.textContent).toContain("Permission denied");
    await click("install-ssh-key-retry");
    expect(byTestId("install-ssh-key-result")).toBeNull();
    expect((byTestId("install-ssh-key-password") as HTMLInputElement).value).toBe("");
  });

  it("offers Copy public key when the server has no POSIX shell", async () => {
    api.installSshPublicKey.mockResolvedValue({ kind: "noPosixShell" });
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    expect(byTestId("install-ssh-key-outcome")!.textContent).toContain("no POSIX shell");
    await click("install-ssh-key-copy");
    expect(writeClipboard).toHaveBeenCalledWith("ssh-ed25519 AAAA me@box");
    const status = byTestId("install-ssh-key-copy-status")!;
    expect(status.getAttribute("data-kind")).toBe("success");
    expect(status.textContent).toContain(t("connection.publicKey.copied"));
  });

  it("says why Copy public key failed, in the shared wording (#8650)", async () => {
    api.installSshPublicKey.mockResolvedValue({ kind: "noPosixShell" });
    api.readSshPublicKey.mockRejectedValue("No id_ed25519_termihub.pub next to the key file");
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    await click("install-ssh-key-copy");
    expect(writeClipboard).not.toHaveBeenCalled();
    const status = byTestId("install-ssh-key-copy-status")!;
    expect(status.getAttribute("data-kind")).toBe("error");
    expect(status.textContent).toContain(t("connection.publicKey.copyFailed"));
    expect(status.textContent).toContain("No id_ed25519_termihub.pub next to the key file");
  });

  it("offers to switch a password connection to the key", async () => {
    const switchToKeyAuth = vi.fn();
    render({ settings: { ...SETTINGS, authMethod: "password" }, switchToKeyAuth });
    typeInto("install-ssh-key-password", "pw");
    await click("install-ssh-key-submit");
    expect(byTestId("install-ssh-key-next")!.textContent).toContain("still signs in");
    await click("install-ssh-key-switch");
    expect(switchToKeyAuth).toHaveBeenCalledTimes(1);
    expect(byTestId("install-ssh-key-switch")).toBeNull();
    expect(byTestId("install-ssh-key-next")!.textContent).toContain("Save and connect");
  });

  it("prefills the form's password and keeps nothing typed after closing", () => {
    render({ settings: { ...SETTINGS, password: "from-form" } });
    expect((byTestId("install-ssh-key-password") as HTMLInputElement).value).toBe("from-form");
    render({ settings: SETTINGS });
    typeInto("install-ssh-key-password", "typed");
    render({ settings: SETTINGS }, false);
    render({ settings: SETTINGS }, true);
    expect((byTestId("install-ssh-key-password") as HTMLInputElement).value).toBe("");
  });

  it("asks for Host and Username before anything else", () => {
    render({ settings: { ...SETTINGS, host: "" } });
    expect(byTestId("install-ssh-key-blocker")!.textContent).toContain("Host");
    expect(byTestId("install-ssh-key-password")).toBeNull();
    expect((byTestId("install-ssh-key-submit") as HTMLButtonElement).disabled).toBe(true);
  });
});
