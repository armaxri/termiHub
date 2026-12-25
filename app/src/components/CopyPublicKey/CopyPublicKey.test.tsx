/**
 * The one "Copy public key" (#8650): reads the public key from a key path or
 * takes the text in hand, puts it on the clipboard and says so in place, in
 * one success and one failure wording.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider } from "@/components/ui";
import { byTestId } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { t } from "@/i18n/catalog";
import {
  CopyPublicKeyButton,
  CopyPublicKeyResult,
  useCopyPublicKey,
  type CopyPublicKey,
  type PublicKeySource,
} from ".";

const api = vi.hoisted(() => ({ readSshPublicKey: vi.fn<(path: string) => Promise<string>>() }));
vi.mock("@/services/api", () => api);

const PUBLIC_KEY = "ssh-ed25519 AAAAC3Nza me@box";

let container: HTMLDivElement;
let root: Root;
let latest: CopyPublicKey;

function Harness({ source }: { source: PublicKeySource }) {
  const action = useCopyPublicKey(source);
  latest = action;
  return (
    <>
      <CopyPublicKeyButton action={action} testId="copy" />
      <CopyPublicKeyResult status={action.status} testId="copy-status" />
    </>
  );
}

function render(source: PublicKeySource) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <Harness source={source} />
      </TooltipProvider>
    );
  });
}

async function clickCopy() {
  await act(async () => {
    byTestId("copy")!.click();
  });
  await flushAsync();
}

const status = () => byTestId("copy-status");

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.readSshPublicKey.mockReset().mockResolvedValue(PUBLIC_KEY);
  vi.mocked(writeClipboard).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useCopyPublicKey (#8650)", () => {
  it("reads the public key of a key path and copies it", async () => {
    render({ keyPath: "~/.ssh/id_ed25519" });
    expect(byTestId("copy")!.textContent).toBe(t("connection.action.copyPublicKey"));
    await clickCopy();
    expect(api.readSshPublicKey).toHaveBeenCalledWith("~/.ssh/id_ed25519");
    expect(writeClipboard).toHaveBeenCalledWith(PUBLIC_KEY);
    expect(status()?.getAttribute("data-kind")).toBe("success");
    expect(status()?.textContent).toBe(t("connection.publicKey.copied"));
  });

  it("copies a public key already in hand without reading a file", async () => {
    render({ publicKey: PUBLIC_KEY });
    await clickCopy();
    expect(api.readSshPublicKey).not.toHaveBeenCalled();
    expect(writeClipboard).toHaveBeenCalledWith(PUBLIC_KEY);
    expect(status()?.textContent).toBe(t("connection.publicKey.copied"));
  });

  it("says a failed read in the one failure wording, with the reason, and copies nothing", async () => {
    api.readSshPublicKey.mockRejectedValue({
      code: "ssh_key",
      message: "No id_x.pub next to the key file.",
    });
    render({ keyPath: "/k/id_x" });
    await clickCopy();
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(status()?.getAttribute("data-kind")).toBe("error");
    expect(status()?.textContent).toBe(
      `${t("connection.publicKey.copyFailed")} No id_x.pub next to the key file.`
    );
  });

  it("says a failed clipboard write in the same failure wording", async () => {
    vi.mocked(writeClipboard).mockRejectedValue(new Error("Clipboard unavailable"));
    render({ publicKey: PUBLIC_KEY });
    await clickCopy();
    expect(status()?.getAttribute("data-kind")).toBe("error");
    expect(status()?.textContent).toBe(
      `${t("connection.publicKey.copyFailed")} Clipboard unavailable`
    );
  });

  it("is disabled without a key", () => {
    render({ keyPath: "  " });
    expect((byTestId("copy") as HTMLButtonElement).disabled).toBe(true);
    render({ publicKey: "" });
    expect((byTestId("copy") as HTMLButtonElement).disabled).toBe(true);
  });

  it("clears the result when the key changes, and on reset", async () => {
    render({ keyPath: "/k/a" });
    await clickCopy();
    expect(status()).not.toBeNull();
    render({ keyPath: "/k/b" });
    expect(status()).toBeNull();
    await clickCopy();
    expect(status()).not.toBeNull();
    act(() => latest.reset());
    expect(status()).toBeNull();
  });
});
