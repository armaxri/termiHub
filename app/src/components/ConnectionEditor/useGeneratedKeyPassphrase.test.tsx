import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const storeCredentialMock = vi.fn<(...args: unknown[]) => Promise<void>>();
const unlockMock = vi.fn<() => Promise<boolean>>();
const toastFailure = vi.fn();
const toastInfo = vi.fn();

vi.mock("@/services/api", () => ({
  storeCredential: (...args: unknown[]) => storeCredentialMock(...args),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: () => unlockMock(),
}));
vi.mock("@/utils/credentialSaveFailure", () => ({
  toastingSaveFailure: (_secret: unknown, write: () => Promise<void>) => async () => {
    try {
      await write();
    } catch (err) {
      toastFailure(err);
      throw err;
    }
  },
}));
vi.mock("@/components/ui", () => ({
  toast: { info: (...args: unknown[]) => toastInfo(...args) },
}));

import {
  useGeneratedKeyPassphrase,
  type GeneratedKeyPassphraseState,
} from "./useGeneratedKeyPassphrase";

// A test value only, never a real secret.
const PASSPHRASE = "test-only-passphrase";
const KEY_PATH = "/home/u/.ssh/id_new";
const SAVE_ON = { authMethod: "key", keyPath: KEY_PATH, savePassword: true };
const SAVE_OFF = { authMethod: "key", keyPath: KEY_PATH, savePassword: false };
const OWNER = { name: "Server", sourceFile: null };

let container: HTMLDivElement;
let root: Root;
let state: GeneratedKeyPassphraseState;

function Probe() {
  state = useGeneratedKeyPassphrase();
  return null;
}

beforeEach(() => {
  storeCredentialMock.mockReset().mockResolvedValue(undefined);
  unlockMock.mockReset().mockResolvedValue(true);
  toastFailure.mockReset();
  toastInfo.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Probe />));
  state.onGenerated({ keyPath: KEY_PATH, passphrase: PASSPHRASE });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useGeneratedKeyPassphrase (#7075)", () => {
  it("saves the passphrase as the connection's key passphrase with Save credentials on", async () => {
    expect(await state.prepareSave(SAVE_ON, vi.fn())).toBe(true);
    await state.storeAfterSave(SAVE_ON, OWNER, "conn-1");
    expect(unlockMock).toHaveBeenCalledTimes(1);
    expect(storeCredentialMock).toHaveBeenCalledWith("conn-1", "key_passphrase", PASSPHRASE, null);
  });

  it("keeps it out of the store with Save credentials off, but still connects with it", async () => {
    expect(await state.prepareSave(SAVE_OFF, vi.fn())).toBe(true);
    await state.storeAfterSave(SAVE_OFF, OWNER, "conn-1");
    expect(unlockMock).not.toHaveBeenCalled();
    expect(storeCredentialMock).not.toHaveBeenCalled();
    expect(state.knownPassphrase(SAVE_OFF)).toBe(PASSPHRASE);
  });

  it("stops the save when the store stays locked", async () => {
    unlockMock.mockResolvedValue(false);
    const refused = vi.fn();
    expect(await state.prepareSave(SAVE_ON, refused)).toBe(false);
    // The editor's footer says why, not a toast (#9891).
    expect(toastInfo).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(String(refused.mock.calls[0][0])).toContain("unlock saved passwords");
    expect(String(refused.mock.calls[0][0])).not.toContain(PASSPHRASE);
  });

  it("reports a refused write with a failure toast and keeps the save", async () => {
    storeCredentialMock.mockRejectedValue(new Error("store refused"));
    await expect(state.storeAfterSave(SAVE_ON, OWNER, "conn-1")).resolves.toBeUndefined();
    expect(toastFailure).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when the save did not land", async () => {
    await state.storeAfterSave(SAVE_ON, OWNER, null);
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });

  it("forgets the passphrase for another key", () => {
    expect(state.knownPassphrase({ ...SAVE_ON, keyPath: "/home/u/.ssh/other" })).toBe(undefined);
  });
});
