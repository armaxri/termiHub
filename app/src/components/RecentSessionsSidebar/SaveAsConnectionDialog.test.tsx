import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SaveAsConnectionDialog } from "./SaveAsConnectionDialog";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import type { CredentialStoreStatusInfo } from "@/types/credential";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      error: toastError,
      failure: (f: ToastFailure) => failureTo(toastError, f),
    },
  };
});

const { storeCredentialMock } = vi.hoisted(() => ({ storeCredentialMock: vi.fn() }));
vi.mock("@/services/api", () => ({ storeCredential: storeCredentialMock }));

const { credStatus, updateConnectionMock } = vi.hoisted(() => ({
  credStatus: { value: null as CredentialStoreStatusInfo | null },
  updateConnectionMock: vi.fn(),
}));
vi.mock("@/store/appStore", () => ({
  useAppStore: (
    selector: (s: {
      credentialStoreStatus: CredentialStoreStatusInfo | null;
      updateConnection: typeof updateConnectionMock;
    }) => unknown
  ) =>
    selector({ credentialStoreStatus: credStatus.value, updateConnection: updateConnectionMock }),
}));

// The storage chooser is asked only by the save path, after the connection is
// saved (#9016): `ensureStorageMock` stands in for it while no store is chosen.
const { ensureStorageMock, chooserAskedBeforeSave } = vi.hoisted(() => ({
  ensureStorageMock: vi.fn(),
  chooserAskedBeforeSave: { value: false },
}));
vi.mock("@/utils/credentialStorageChoice", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/credentialStorageChoice")>();
  return {
    ...actual,
    saveAfterStorageChoice: async (save: () => Promise<void>) => {
      if (actual.credentialStorageNeedsChoice(credStatus.value)) {
        if (!((await ensureStorageMock()) as boolean)) return false;
      }
      await save();
      return true;
    },
  };
});

const { openSetupMock } = vi.hoisted(() => ({ openSetupMock: vi.fn() }));
vi.mock("@/components/CredentialStorage/openCredentialStorageSetup", () => ({
  openCredentialStorageSetup: openSetupMock,
}));

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** Set a controlled input's value the way the DOM would on user typing. */
function typeInto(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const entry: SessionHistoryEntry = {
  dedupKey: "ssh:admin@prod:22",
  title: "admin@prod",
  connectionType: "ssh",
  config: { type: "ssh", config: { host: "prod", username: "admin", port: 22 } },
  firstUsed: 1,
  lastUsed: 2,
  useCount: 1,
  pinned: false,
  promoted: false,
};

const folders: ConnectionFolder[] = [{ id: "f1", name: "Work", parentId: null, isExpanded: true }];

function render(props: Partial<React.ComponentProps<typeof SaveAsConnectionDialog>> = {}): {
  onSave: Mock;
  onOpenChange: Mock;
} {
  const onSave = (props.onSave ?? vi.fn().mockResolvedValue(undefined)) as Mock;
  const onOpenChange = (props.onOpenChange ?? vi.fn()) as Mock;
  act(() =>
    root.render(
      <SaveAsConnectionDialog
        entry={props.entry ?? entry}
        folders={props.folders ?? folders}
        onOpenChange={onOpenChange}
        onSave={onSave}
      />
    )
  );
  return { onSave, onOpenChange };
}

async function clickSave() {
  await act(async () => {
    (query("save-as-connection-submit") as HTMLButtonElement).click();
    await Promise.resolve();
  });
}

describe("SaveAsConnectionDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    credStatus.value = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("pre-fills name and connection fields from the entry", () => {
    render();
    expect((query("save-as-connection-name") as HTMLInputElement).value).toBe("admin@prod");
    expect((query("save-as-connection-host") as HTMLInputElement).value).toBe("prod");
    expect((query("save-as-connection-port") as HTMLInputElement).value).toBe("22");
    expect((query("save-as-connection-username") as HTMLInputElement).value).toBe("admin");
  });

  it("creates a connection carrying the (unedited) fields on save", async () => {
    const { onSave, onOpenChange } = render();
    await clickSave();

    expect(onSave).toHaveBeenCalledTimes(1);
    const [connection, dedupKey] = onSave.mock.calls[0] as [SavedConnection, string];
    expect(connection.name).toBe("admin@prod");
    expect(connection.config.config).toMatchObject({
      host: "prod",
      username: "admin",
      port: 22,
      authMethod: "password",
    });
    expect(dedupKey).toBe("ssh:admin@prod:22");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("writes edited host and username into the saved connection", async () => {
    const { onSave } = render();
    typeInto(query("save-as-connection-host") as HTMLInputElement, "prod-db.example.com");
    typeInto(query("save-as-connection-username") as HTMLInputElement, "root");
    await clickSave();

    const [connection] = onSave.mock.calls[0] as [SavedConnection];
    expect(connection.config.config).toMatchObject({
      host: "prod-db.example.com",
      username: "root",
    });
  });

  it("shows an empty name under the field and disables Save, with no toast (#9501)", async () => {
    const { onSave } = render();
    const name = query("save-as-connection-name") as HTMLInputElement;
    expect(document.querySelector('[data-testid="field-error"]')).toBeNull();

    typeInto(name, "   ");
    const submit = query("save-as-connection-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    const error = document.querySelector('[data-testid="field-error"]');
    expect(error?.textContent).toContain("Name is required.");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    await clickSave();

    expect(onSave).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();

    typeInto(name, "web");
    expect(submit.disabled).toBe(false);
    expect(document.querySelector('[data-testid="field-error"]')).toBeNull();
  });

  it("storage off: the shared row says passwords aren't saved, with Turn on saving (#9016)", () => {
    credStatus.value = { mode: "none", status: "unlocked", storageChosen: true };
    const { onOpenChange } = render();
    // No disabled private box and no plain-text Settings path.
    expect(query("save-as-connection-save-checkbox")).toBeNull();
    expect(query("save-as-connection-password")).toBeNull();
    expect(container.textContent).not.toContain("Settings ▸ Passwords");
    const line = query("save-as-connection-storage-off");
    expect(line?.className).toBe("password-prompt__storage-off");
    expect(line?.textContent).toContain("Passwords aren't saved.");

    act(() => (query("save-as-connection-enable-storage") as HTMLButtonElement).click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(openSetupMock).toHaveBeenCalledTimes(1);
  });

  it("active store: the shared row with its hint (#9016)", () => {
    credStatus.value = { mode: "master_password", status: "unlocked" };
    render();
    expect(query("save-as-connection-save-label")?.className).toBe("password-prompt__save-label");
    expect(query("save-as-connection-save-hint")?.textContent).toBe("Saved with the connection.");
  });

  it("stores the password once the connection is saved", async () => {
    credStatus.value = { mode: "master_password", status: "unlocked" };
    const onSave = vi.fn().mockResolvedValue(undefined);
    render({ onSave });

    await act(async () => {
      (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    typeInto(query("save-as-connection-password") as HTMLInputElement, "s3cret");
    await clickSave();

    expect(storeCredentialMock).toHaveBeenCalledTimes(1);
    const [connId, credType, value] = storeCredentialMock.mock.calls[0] as [string, string, string];
    expect(credType).toBe("password");
    expect(value).toBe("s3cret");
    expect(onSave).toHaveBeenCalledTimes(1);
    const [connection] = onSave.mock.calls[0] as [SavedConnection];
    expect(connection.id).toBe(connId);
    expect(connection.config.config).toMatchObject({ savePassword: true });
    expect(onSave.mock.invocationCallOrder[0]).toBeLessThan(
      storeCredentialMock.mock.invocationCallOrder[0]
    );
  });

  it("renders the password field via the shared PasswordInput primitive (reveal toggle)", async () => {
    credStatus.value = { mode: "master_password", status: "unlocked" };
    render();

    await act(async () => {
      (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
      await Promise.resolve();
    });

    const input = query("save-as-connection-password") as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.type).toBe("password");
    // The shared primitive wraps the input and adds a visibility toggle button.
    const wrapper = input.closest(".password-input");
    expect(wrapper).not.toBeNull();
    const toggle = wrapper!.querySelector(".password-input__toggle") as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    act(() => toggle.click());
    expect(input.type).toBe("text");
  });

  it("says so when storing the password fails; the connection stays saved", async () => {
    credStatus.value = { mode: "master_password", status: "unlocked" };
    storeCredentialMock.mockRejectedValueOnce(new Error("locked"));
    const onSave = vi.fn().mockResolvedValue(undefined);
    render({ onSave });

    await act(async () => {
      (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    typeInto(query("save-as-connection-password") as HTMLInputElement, "s3cret");
    await clickSave();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(storeCredentialMock).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalled();
    // The flag never claims a password that was not stored.
    const [saved] = onSave.mock.calls[0] as [SavedConnection];
    expect(updateConnectionMock).toHaveBeenCalledTimes(1);
    const [updated] = updateConnectionMock.mock.calls[0] as [SavedConnection];
    expect(updated.id).toBe(saved.id);
    expect(updated.config.config).toMatchObject({ savePassword: false });
  });

  it("leaves the flag on and updates nothing when the password is stored", async () => {
    credStatus.value = { mode: "master_password", status: "unlocked" };
    render();
    await act(async () => {
      (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    typeInto(query("save-as-connection-password") as HTMLInputElement, "s3cret");
    await clickSave();
    expect(storeCredentialMock).toHaveBeenCalledTimes(1);
    expect(updateConnectionMock).not.toHaveBeenCalled();
  });

  it("never sets the flag when the box is ticked but no password typed", async () => {
    credStatus.value = { mode: "master_password", status: "unlocked" };
    const { onSave } = render();
    await act(async () => {
      (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await clickSave();
    const [connection] = onSave.mock.calls[0] as [SavedConnection];
    expect(connection.config.config).not.toHaveProperty("savePassword");
    expect(storeCredentialMock).not.toHaveBeenCalled();
  });

  describe("first-use storage chooser (#5187)", () => {
    const fresh: CredentialStoreStatusInfo = {
      mode: "none",
      status: "unavailable",
      storageChosen: false,
    };

    it("keeps the save box live before any storage choice exists", () => {
      credStatus.value = fresh;
      render();
      const box = query("save-as-connection-save-checkbox") as HTMLButtonElement;
      expect(box.disabled).toBe(false);
      expect(box.getAttribute("aria-checked")).toBe("false");
    });

    it("shows the choose hint, and ticking only ticks: no chooser before the save", async () => {
      credStatus.value = fresh;
      render();
      expect(query("save-as-connection-save-choose-hint")).not.toBeNull();
      await act(async () => {
        (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
        await Promise.resolve();
      });
      expect(ensureStorageMock).not.toHaveBeenCalled();
      expect(query("save-as-connection-save-checkbox")?.getAttribute("aria-checked")).toBe("true");
      expect(query("save-as-connection-password")).not.toBeNull();
    });

    it("asks where to store after the connection is saved, then stores", async () => {
      credStatus.value = fresh;
      const onSave = vi.fn().mockImplementation(() => {
        chooserAskedBeforeSave.value = ensureStorageMock.mock.calls.length > 0;
        return Promise.resolve();
      });
      ensureStorageMock.mockImplementation(() => {
        credStatus.value = { mode: "os_keychain", status: "unlocked", storageChosen: true };
        return Promise.resolve(true);
      });
      render({ onSave });

      await act(async () => {
        (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
        await Promise.resolve();
      });
      typeInto(query("save-as-connection-password") as HTMLInputElement, "s3cret");
      await clickSave();
      await act(async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(chooserAskedBeforeSave.value).toBe(false);
      expect(ensureStorageMock).toHaveBeenCalledTimes(1);
      expect(storeCredentialMock).toHaveBeenCalledTimes(1);
      expect(storeCredentialMock.mock.calls[0][2]).toBe("s3cret");
    });

    it("saves no password when the chooser is canceled", async () => {
      credStatus.value = fresh;
      ensureStorageMock.mockResolvedValue(false);
      const onSave = vi.fn().mockResolvedValue(undefined);
      render({ onSave });

      await act(async () => {
        (query("save-as-connection-save-checkbox") as HTMLButtonElement).click();
        await Promise.resolve();
      });
      typeInto(query("save-as-connection-password") as HTMLInputElement, "s3cret");
      await clickSave();
      await act(async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(ensureStorageMock).toHaveBeenCalledTimes(1);
      expect(storeCredentialMock).not.toHaveBeenCalled();
      // Declined: the saved connection's flag is turned back off.
      expect(updateConnectionMock).toHaveBeenCalledTimes(1);
      const [updated] = updateConnectionMock.mock.calls[0] as [SavedConnection];
      expect(updated.config.config).toMatchObject({ savePassword: false });
    });
  });
});
