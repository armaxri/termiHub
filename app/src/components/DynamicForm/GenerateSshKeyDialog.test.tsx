import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider } from "@/components/ui";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { t } from "@/i18n/catalog";
import { offReasonOf } from "@/test/offReason";
import { GenerateSshKeyDialog } from "./GenerateSshKeyDialog";

const api = vi.hoisted(() => ({
  sshKeygenDefaults: vi.fn(),
  generateSshKey: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const KEY = {
  privateKeyPath: "/home/u/.ssh/id_ed25519_termihub",
  publicKeyPath: "/home/u/.ssh/id_ed25519_termihub.pub",
  publicKey: "ssh-ed25519 AAAAC3Nza me@box",
  fingerprint: "SHA256:abc",
};

let container: HTMLDivElement;
let root: Root;
let onGenerated: ReturnType<typeof vi.fn<(path: string) => void>>;
let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;

async function renderOpen() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <GenerateSshKeyDialog open onOpenChange={onOpenChange} onGenerated={onGenerated} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function input(testId: string): HTMLInputElement {
  return byTestId(testId) as HTMLInputElement;
}

async function clickSubmit() {
  await act(async () => {
    byTestId("generate-ssh-key-submit")!.click();
  });
  await flushAsync();
}

describe("GenerateSshKeyDialog (#6967)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onGenerated = vi.fn<(path: string) => void>();
    onOpenChange = vi.fn<(open: boolean) => void>();
    api.sshKeygenDefaults.mockReset().mockResolvedValue({
      path: "/home/u/.ssh/id_ed25519_termihub",
      comment: "me@box",
    });
    api.generateSshKey.mockReset().mockResolvedValue(KEY);
    vi.mocked(writeClipboard).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("starts from the suggested free path and user@host comment", async () => {
    await renderOpen();
    expect(input("generate-ssh-key-path").value).toBe("/home/u/.ssh/id_ed25519_termihub");
    expect(input("generate-ssh-key-comment").value).toBe("me@box");
    expect(document.body.textContent).toContain("id_ed25519_termihub.pub");
  });

  it("generates an unencrypted key, fills Key path and shows the public key", async () => {
    await renderOpen();
    await clickSubmit();
    expect(api.generateSshKey).toHaveBeenCalledWith({
      path: "/home/u/.ssh/id_ed25519_termihub",
      passphrase: undefined,
      comment: "me@box",
    });
    expect(onGenerated).toHaveBeenCalledWith(KEY.privateKeyPath);
    expect((byTestId("generate-ssh-key-public") as HTMLTextAreaElement).value).toBe(KEY.publicKey);
    expect(byTestId("generate-ssh-key-created")?.textContent).toContain(KEY.privateKeyPath);
  });

  it("sends the passphrase only once it is repeated correctly", async () => {
    await renderOpen();
    typeInto("generate-ssh-key-passphrase", "correct horse battery");
    expect(byTestId("generate-ssh-key-strength")).not.toBeNull();
    // Off with a reason (#9319): the footer says the passphrase needs repeating.
    expect(offReasonOf(byTestId("generate-ssh-key-submit"))).toBe(
      "Type the passphrase again to confirm it."
    );
    expect(
      byTestId("generate-ssh-key-submit-reason")!.closest(".ui-modal__foot-note")
    ).not.toBeNull();

    typeInto("generate-ssh-key-confirm", "correct horse batterx");
    expect(document.body.textContent).toContain("Passphrases do not match.");
    expect(offReasonOf(byTestId("generate-ssh-key-submit"))).toBe("Passphrases do not match.");

    typeInto("generate-ssh-key-confirm", "correct horse battery");
    await clickSubmit();
    expect(api.generateSshKey).toHaveBeenCalledWith(
      expect.objectContaining({ passphrase: "correct horse battery" })
    );
  });

  it("shows the backend's refusal to overwrite and keeps the form", async () => {
    api.generateSshKey.mockRejectedValue(
      "/home/u/.ssh/id_ed25519_termihub already exists. Choose another name; termiHub never overwrites a key."
    );
    await renderOpen();
    await clickSubmit();
    // On the Key file field, the one the user has to change (#10166).
    const path = input("generate-ssh-key-path");
    expect(path.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(path);
    const fieldError = path.closest(".ui-field")!.querySelector('[data-testid="field-error"]');
    expect(fieldError?.textContent).toContain("already exists");
    expect(byTestId("generate-ssh-key-error")).toBeNull();
    expect(onGenerated).not.toHaveBeenCalled();
    // No success flash next to the error (#10166).
    expect(byTestId("generate-ssh-key-submit")!.classList.contains("ui-btn--success")).toBe(false);
    // Editing the path clears the field error.
    typeInto("generate-ssh-key-path", "/home/u/.ssh/id_other");
    expect(input("generate-ssh-key-path").getAttribute("aria-invalid")).not.toBe("true");
  });

  it("keeps any other failure at the bottom, with no success flash (#10166)", async () => {
    api.generateSshKey.mockRejectedValue("Key generation failed: permission denied");
    await renderOpen();
    await clickSubmit();
    expect(byTestId("generate-ssh-key-error")?.textContent).toContain("permission denied");
    expect(input("generate-ssh-key-path").getAttribute("aria-invalid")).not.toBe("true");
    expect(byTestId("generate-ssh-key-submit")!.classList.contains("ui-btn--success")).toBe(false);
  });

  it("disables Generate without a file name", async () => {
    await renderOpen();
    expect(offReasonOf(byTestId("generate-ssh-key-submit"))).toBeNull();
    typeInto("generate-ssh-key-path", "  ");
    const submit = byTestId("generate-ssh-key-submit") as HTMLButtonElement;
    // Off with a reason (#9319): reachable, and the footer says why.
    expect(submit.disabled).toBe(false);
    expect(offReasonOf(submit)).toBe("Choose where to save the key.");
    await clickSubmit();
    expect(api.generateSshKey).not.toHaveBeenCalled();
  });

  it("copies the new public key and says so in place", async () => {
    await renderOpen();
    await clickSubmit();
    await act(async () => {
      byTestId("generate-ssh-key-copy")!.click();
    });
    await flushAsync();
    expect(writeClipboard).toHaveBeenCalledWith(KEY.publicKey);
    const status = byTestId("generate-ssh-key-copy-status");
    expect(status?.getAttribute("data-kind")).toBe("success");
    expect(status?.textContent).toContain(t("connection.publicKey.copied"));
  });

  it("says why the copy failed, in the shared wording (#8650)", async () => {
    vi.mocked(writeClipboard).mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await renderOpen();
    await clickSubmit();
    await act(async () => {
      byTestId("generate-ssh-key-copy")!.click();
    });
    await flushAsync();
    const status = byTestId("generate-ssh-key-copy-status");
    expect(status?.getAttribute("data-kind")).toBe("error");
    expect(status?.textContent).toContain(t("connection.publicKey.copyFailed"));
    expect(status?.textContent).toContain("Clipboard unavailable");
    expect(status?.textContent).not.toContain("Could not copy");
  });
});
