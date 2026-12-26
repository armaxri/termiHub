import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { MasterPasswordSetUp } from "./MasterPasswordSetUp";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, setUpMasterPassword: vi.fn() };
});

import { setUpMasterPassword } from "@/services/api";

const mockedSetUp = vi.mocked(setUpMasterPassword);
let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function setInputValue(id: string, value: string) {
  const input = q(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
    input,
    value
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("MasterPasswordSetUp (#9017)", () => {
  const load = vi.fn().mockResolvedValue(undefined);

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState({ loadCredentialStoreStatus: load });
    await act(async () => root.render(<MasterPasswordSetUp />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("sets the new master password and refreshes the status", async () => {
    mockedSetUp.mockResolvedValueOnce(undefined);
    await act(async () => {
      setInputValue("master-password-set-up-input", "newpass123");
      setInputValue("master-password-set-up-confirm-input", "newpass123");
    });
    await act(async () => q("master-password-set-up-confirm")!.click());
    expect(mockedSetUp).toHaveBeenCalledWith("newpass123");
    expect(load).toHaveBeenCalled();
  });

  it("rates the new master password with the shared strength meter (#9317)", async () => {
    await act(async () => setInputValue("master-password-set-up-input", "Password1"));
    expect(q("master-password-set-up-strength")?.dataset.strength).toBe("weak");
  });

  it("refuses mismatched passwords without calling the backend", async () => {
    await act(async () => {
      setInputValue("master-password-set-up-input", "newpass123");
      setInputValue("master-password-set-up-confirm-input", "different1");
    });
    await act(async () => q("master-password-set-up-confirm")!.click());
    expect(mockedSetUp).not.toHaveBeenCalled();
  });

  it("shows a backend refusal inline", async () => {
    mockedSetUp.mockRejectedValueOnce("A master password is already set.");
    await act(async () => {
      setInputValue("master-password-set-up-input", "newpass123");
      setInputValue("master-password-set-up-confirm-input", "newpass123");
    });
    await act(async () => q("master-password-set-up-confirm")!.click());
    expect(container.textContent).toContain("A master password is already set.");
    expect(load).not.toHaveBeenCalled();
  });
});
