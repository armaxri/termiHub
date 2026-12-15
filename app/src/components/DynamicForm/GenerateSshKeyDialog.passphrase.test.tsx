import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { GenerateSshKeyDialog } from "./GenerateSshKeyDialog";
import {
  KeyPassphraseHandoffContext,
  type GeneratedKeyPassphrase,
  type KeyPassphraseHandoff,
} from "./generatedKeyPassphrase";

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
// A test value only, never a real secret.
const PASSPHRASE = "correct horse battery staple";

let container: HTMLDivElement;
let root: Root;
let handedOver: ReturnType<typeof vi.fn<(key: GeneratedKeyPassphrase) => void>>;
let turnOnSave: ReturnType<typeof vi.fn<() => void>>;

function render(handoff: KeyPassphraseHandoff | null) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyPassphraseHandoffContext.Provider value={handoff}>
          <GenerateSshKeyDialog open onOpenChange={() => {}} onGenerated={() => {}} />
        </KeyPassphraseHandoffContext.Provider>
      </TooltipProvider>
    );
  });
}

function handoff(saveCredentials: boolean, canOptIn = true): KeyPassphraseHandoff {
  return {
    saveCredentials,
    turnOnSaveCredentials: canOptIn ? turnOnSave : undefined,
    onGenerated: handedOver,
  };
}

async function generate(passphrase: string) {
  await flushAsync();
  if (passphrase) {
    typeInto("generate-ssh-key-passphrase", passphrase);
    typeInto("generate-ssh-key-confirm", passphrase);
  }
  await act(async () => {
    byTestId("generate-ssh-key-submit")!.click();
  });
  await flushAsync();
}

describe("GenerateSshKeyDialog passphrase hand-off (#7075)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    handedOver = vi.fn<(key: GeneratedKeyPassphrase) => void>();
    turnOnSave = vi.fn<() => void>();
    api.sshKeygenDefaults.mockReset().mockResolvedValue({
      path: KEY.privateKeyPath,
      comment: "me@box",
    });
    api.generateSshKey.mockReset().mockResolvedValue(KEY);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("hands the passphrase to the form with the new key's path", async () => {
    render(handoff(false));
    await generate(PASSPHRASE);
    expect(handedOver).toHaveBeenCalledWith({
      keyPath: KEY.privateKeyPath,
      passphrase: PASSPHRASE,
    });
  });

  it("never shows the passphrase on the success screen", async () => {
    render(handoff(true));
    await generate(PASSPHRASE);
    expect(byTestId("generate-ssh-key-result")).not.toBeNull();
    expect(document.body.textContent).not.toContain(PASSPHRASE);
  });

  it("says the passphrase is saved while Save credentials is on", async () => {
    render(handoff(true));
    await generate(PASSPHRASE);
    expect(byTestId("generate-ssh-key-passphrase-note")!.textContent).toContain(
      "saved with this connection"
    );
    expect(byTestId("generate-ssh-key-save-passphrase")).toBeNull();
  });

  it("says it is not saved and offers the opt-in while Save credentials is off", async () => {
    render(handoff(false));
    await generate(PASSPHRASE);
    expect(byTestId("generate-ssh-key-passphrase-note")!.textContent).toContain("not saved");
    act(() => byTestId("generate-ssh-key-save-passphrase")!.click());
    expect(turnOnSave).toHaveBeenCalledTimes(1);
  });

  it("offers no opt-in where Save credentials cannot be ticked", async () => {
    render(handoff(false, false));
    await generate(PASSPHRASE);
    expect(byTestId("generate-ssh-key-passphrase-note")).not.toBeNull();
    expect(byTestId("generate-ssh-key-save-passphrase")).toBeNull();
  });

  it("hands nothing over and says nothing for a key without a passphrase", async () => {
    render(handoff(false));
    await generate("");
    expect(handedOver).not.toHaveBeenCalled();
    expect(byTestId("generate-ssh-key-passphrase-outcome")).toBeNull();
  });

  it("works unchanged outside a form that takes the passphrase", async () => {
    render(null);
    await generate(PASSPHRASE);
    expect(byTestId("generate-ssh-key-result")).not.toBeNull();
    expect(byTestId("generate-ssh-key-passphrase-outcome")).toBeNull();
  });
});
