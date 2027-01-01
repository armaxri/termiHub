import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import {
  chooseMenuItem,
  expectOneRowMenu,
  keyDown,
  pressOnRow,
  renameField,
  rightClick,
  typeIn,
} from "@/test/rowMenuContract";
import { flushAsync } from "@/test/flushAsync";
import { tooltipOf } from "@/test/tooltip";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";

vi.mock("@/services/namedCredentials", async () => {
  const actual = await vi.importActual<typeof import("@/services/namedCredentials")>(
    "@/services/namedCredentials"
  );
  return {
    ...actual,
    listNamedCredentials: vi.fn(),
    createNamedCredential: vi.fn(),
    renameNamedCredential: vi.fn(),
    rotateNamedCredential: vi.fn(),
    deleteNamedCredential: vi.fn(),
  };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), failure: vi.fn() },
  };
});

import {
  createNamedCredential,
  deleteNamedCredential,
  listNamedCredentials,
  renameNamedCredential,
  rotateNamedCredential,
} from "@/services/namedCredentials";
import { TooltipProvider } from "@/components/ui";
import {
  SharedCredentialsSettings,
  sharedCredentialNameError,
  usageSummary,
} from "./SharedCredentialsSettings";

const mockedList = vi.mocked(listNamedCredentials);
const mockedCreate = vi.mocked(createNamedCredential);
const mockedRotate = vi.mocked(rotateNamedCredential);
const mockedDelete = vi.mocked(deleteNamedCredential);
const mockedRename = vi.mocked(renameNamedCredential);

const BASTION: NamedCredentialEntry = {
  credential: { id: "nc-1", name: "Bastion", kind: "password", createdAt: "t" },
  usages: [
    { ownerKind: "connection", ownerId: "Work/web", ownerName: "web" },
    { ownerKind: "agent", ownerId: "agent-1", ownerName: "Pi" },
  ],
};

const DEPLOY: NamedCredentialEntry = {
  credential: { id: "nc-2", name: "Deploy key", kind: "key_passphrase", createdAt: "t" },
  usages: [],
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function setInputValue(testId: string, value: string) {
  const input = query(testId) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

async function render(mode: "master_password" | "os_keychain" | "none", status = "unlocked") {
  useAppStore.setState({
    credentialStoreStatus: { mode, status: status as "unlocked" | "locked" | "unavailable" },
  });
  await act(async () =>
    root.render(
      <TooltipProvider>
        <SharedCredentialsSettings />
      </TooltipProvider>
    )
  );
}

function row(id = "nc-1"): HTMLElement {
  return query(`shared-credential-${id}`)!;
}

/** Choose an item of the row's shared menu, opened by right-click. */
async function chooseFromMenu(itemTestId: string, id = "nc-1") {
  rightClick(row(id));
  await act(async () => {
    chooseMenuItem(itemTestId);
    await Promise.resolve();
  });
}

describe("SharedCredentialsSettings (#3557)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    mockedList.mockResolvedValue([BASTION]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("summarizes usage", () => {
    expect(usageSummary([])).toBe("Not used");
    expect(usageSummary(BASTION.usages)).toBe("Used by 2 connections");
    expect(usageSummary(BASTION.usages.slice(0, 1))).toBe("Used by 1 connection");
  });

  it("lists credentials with kind and usage", async () => {
    await render("master_password");
    const row = query("shared-credential-nc-1");
    expect(row?.textContent).toContain("Bastion");
    expect(row?.textContent).toContain("Password · Used by 2 connections");
  });

  it("names the users in the shared tooltip and the row's name, never a native title (#9786)", async () => {
    await render("master_password");
    const row = query("shared-credential-nc-1")!;
    const meta = row.querySelector(".shared-credentials__meta")!;
    expect(meta.hasAttribute("title")).toBe(false);
    expect(tooltipOf(meta)).toBe("web, Pi");
    expect(row.getAttribute("aria-label")).toBe(
      "Bastion, Password · Used by 2 connections: web, Pi"
    );
  });

  it("collapses creating behind one line when credential storage is off (#5685)", async () => {
    mockedList.mockResolvedValue([]);
    await render("none");
    expect(query("shared-credentials-unavailable")?.textContent).toBe(
      "Passwords aren't saved — choose Secret Service keyring or Master password above to use shared credentials."
    );
    expect(query("shared-credentials-create")).toBeNull();
  });

  // #5875: with passwords not saved the section is its heading and one muted line.
  it("collapses to the heading and the storage-off line while passwords are not saved", async () => {
    mockedList.mockResolvedValue([]);
    await render("none");
    const section = query("shared-credentials")!;
    expect(section.dataset.collapsed).toBe("true");
    expect(query("shared-credentials-description")).toBeNull();
    const lines = section.querySelectorAll("p");
    expect(lines).toHaveLength(1);
    expect(lines[0].classList.contains("settings-panel__description")).toBe(true);
    expect(lines[0].dataset.testid).toBe("shared-credentials-unavailable");
  });

  it.each(["os_keychain", "master_password"] as const)(
    "keeps the full description in %s mode",
    async (mode) => {
      mockedList.mockResolvedValue([]);
      await render(mode);
      expect(query("shared-credentials")!.dataset.collapsed).toBeUndefined();
      expect(query("shared-credentials-description")?.textContent).toMatch(
        /^A password or key passphrase that several connections use\./
      );
      expect(query("shared-credentials-unavailable")).toBeNull();
      expect(query("shared-credentials-create")).not.toBeNull();
    }
  );

  it("shows the shared empty list with its next step when there are none (#10022)", async () => {
    mockedList.mockResolvedValue([]);
    await render("master_password");
    await flushAsync();
    const empty = query("shared-credentials-empty")!;
    expect(empty.classList.contains("ui-empty--panel")).toBe(true);
    expect(empty.querySelector(".ui-empty__title")?.textContent).toBe("No shared credentials yet");
    expect(empty.querySelector(".ui-empty__description")?.textContent).toBe(
      "Use New shared credential\u2026 to save one secret that several connections use."
    );
    expect(query("shared-credentials-list")).toBeNull();
  });

  it("shows no empty list while there are credentials or storage is off", async () => {
    await render("master_password");
    await flushAsync();
    expect(query("shared-credentials-list")).not.toBeNull();
    expect(query("shared-credentials-empty")).toBeNull();
    mockedList.mockResolvedValue([]);
    act(() => root.unmount());
    root = createRoot(container);
    await render("none");
    await flushAsync();
    expect(query("shared-credentials-empty")).toBeNull();
  });

  it("keeps creating disabled, not hidden, before a master password is set", async () => {
    await render("master_password", "unavailable");
    expect(query("shared-credentials-unavailable")?.textContent).toBe(
      "Set up a master password first."
    );
    expect((query("shared-credentials-create") as HTMLButtonElement).disabled).toBe(true);
  });

  it("creates a credential after the secret is confirmed", async () => {
    mockedCreate.mockResolvedValue(BASTION.credential);
    await render("os_keychain");
    await click("shared-credentials-create");
    setInputValue("shared-credential-name", "Bastion 2");
    setInputValue("shared-credential-secret", "s3cret");
    setInputValue("shared-credential-confirm", "different");
    await click("shared-credential-submit");
    // The mismatch shows live under the confirmation (#8645), not again on submit.
    expect(query("shared-credential-mismatch")?.textContent).toBe("Passwords do not match.");
    expect(mockedCreate).not.toHaveBeenCalled();

    setInputValue("shared-credential-confirm", "s3cret");
    await click("shared-credential-submit");
    expect(mockedCreate).toHaveBeenCalledWith("Bastion 2", "password", "s3cret");
  });

  it("asks to unlock a locked store before rotating", async () => {
    const requestUnlock = vi.fn().mockResolvedValue(false);
    useAppStore.setState({ requestUnlock });
    await render("master_password", "locked");
    await chooseFromMenu("shared-credential-rotate-nc-1");
    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(query("shared-credential-dialog-title")).toBeNull();
  });

  it("rotates the secret", async () => {
    mockedRotate.mockResolvedValue(BASTION.credential);
    await render("master_password");
    await chooseFromMenu("shared-credential-rotate-nc-1");
    setInputValue("shared-credential-secret", "new-secret");
    setInputValue("shared-credential-confirm", "new-secret");
    await click("shared-credential-submit");
    expect(mockedRotate).toHaveBeenCalledWith("nc-1", "new-secret");
  });

  describe("deleting a credential in use (#9755)", () => {
    const dialog = () => query("shared-credential-in-use-dialog");

    function expectInUseDialog(name: string, users: string[]) {
      expect(query("confirm-delete-dialog")).toBeNull();
      expect(dialog()).not.toBeNull();
      expect(query("shared-credential-in-use-title")?.textContent).toBe(`“${name}” is in use`);
      expect(dialog()?.textContent).toContain(
        "Switch these connections to another password source first:"
      );
      const links = Array.from(
        dialog()!.querySelectorAll<HTMLButtonElement>("[data-testid^='shared-credential-user-']")
      );
      expect(links.map((l) => l.textContent)).toEqual(users);
      // One way out, and nothing destructive.
      expect(query("shared-credential-in-use-close")?.textContent).toBe("Close");
      expect(dialog()!.querySelector(".ui-btn--danger")).toBeNull();
    }

    it("opens the in-use dialog from the row menu, never the delete confirmation", async () => {
      await render("master_password");
      await chooseFromMenu("shared-credential-delete-nc-1");
      expectInUseDialog("Bastion", ["web", "Pi (remote agent)"]);
      expect(mockedDelete).not.toHaveBeenCalled();
    });

    it("opens the in-use dialog with the Delete key on the row", async () => {
      await render("master_password");
      pressOnRow(row(), "Delete");
      await act(async () => await Promise.resolve());
      expectInUseDialog("Bastion", ["web", "Pi (remote agent)"]);
    });

    it("does not ask to unlock just to say a credential is in use", async () => {
      const requestUnlock = vi.fn().mockResolvedValue(false);
      useAppStore.setState({ requestUnlock });
      await render("master_password", "locked");
      await chooseFromMenu("shared-credential-delete-nc-1");
      expect(requestUnlock).not.toHaveBeenCalled();
      expect(dialog()).not.toBeNull();
    });

    it.each([
      ["a connection", "shared-credential-user-connection-Work/web", "Work/web"],
      ["a remote agent", "shared-credential-user-agent-agent-1", "agent-1"],
    ])("opens the editor of %s from its link and closes", async (_what, testId, ownerId) => {
      const openConnectionEditorTab = vi.fn();
      useAppStore.setState({ openConnectionEditorTab });
      await render("master_password");
      await chooseFromMenu("shared-credential-delete-nc-1");
      await click(testId);
      expect(openConnectionEditorTab).toHaveBeenCalledWith(ownerId);
      expect(dialog()).toBeNull();
    });

    it("shows a refusal from the backend in the same dialog, with no callout", async () => {
      // The list said nobody used it, but a connection started to meanwhile.
      mockedList.mockResolvedValue([BASTION, DEPLOY]);
      mockedDelete.mockRejectedValue({
        kind: "inUse",
        message: "“Deploy key” is used by 1 connection.",
        usages: [{ ownerKind: "connection", ownerId: "Work/ci", ownerName: "ci" }],
      });
      await render("master_password");
      await chooseFromMenu("shared-credential-delete-nc-2", "nc-2");
      expect(query("confirm-delete-dialog")).not.toBeNull();
      await click("confirm-delete-confirm");
      expect(mockedDelete).toHaveBeenCalledWith("nc-2");
      expectInUseDialog("Deploy key", ["ci"]);
      expect(query("shared-credentials-in-use")).toBeNull();
    });

    it("gives focus back to the row when the dialog closes", async () => {
      await render("master_password");
      pressOnRow(row(), "Delete");
      await act(async () => await Promise.resolve());
      await click("shared-credential-in-use-close");
      await flushAsync();
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(row());
    });
  });

  describe("rename and the row menu (#9688)", () => {
    it("gives each row the shared row menu: Rename, Change secret…, Delete…", async () => {
      await render("master_password");
      expect(expectOneRowMenu(row())).toEqual([
        "RenameF2",
        "Change secret…",
        "---",
        "Delete…Delete",
      ]);
    });

    it("takes one Tab stop for the list: the row, never its … button (#9758)", async () => {
      await render("master_password");
      const list = query("shared-credentials-list")!;
      const stops = Array.from(
        list.querySelectorAll<HTMLElement>("button, a, input, [tabindex]")
      ).filter((e) => e.tabIndex >= 0);
      expect(stops).toEqual([row()]);
    });

    it("renames in place with F2 on the row, without a dialog", async () => {
      mockedRename.mockResolvedValue({ ...BASTION.credential, name: "Jump host" });
      await render("master_password");
      pressOnRow(row(), "F2");
      const field = renameField()!;
      expect(field).not.toBeNull();
      expect(field.value).toBe("Bastion");
      expect(query("shared-credential-dialog-title")).toBeNull();
      typeIn(field, "Jump host");
      keyDown(field, "Enter");
      await act(async () => await Promise.resolve());
      expect(mockedRename).toHaveBeenCalledWith("nc-1", "Jump host");
      expect(renameField()).toBeNull();
    });

    it("renames in place from the row menu's Rename", async () => {
      mockedRename.mockResolvedValue({ ...BASTION.credential, name: "Jump host" });
      await render("master_password");
      await chooseFromMenu("shared-credential-menu-rename-nc-1");
      const field = renameField()!;
      expect(field).not.toBeNull();
      typeIn(field, "Jump host");
      keyDown(field, "Enter");
      await act(async () => await Promise.resolve());
      expect(mockedRename).toHaveBeenCalledWith("nc-1", "Jump host");
    });

    it("cancels with Escape and keeps the name", async () => {
      await render("master_password");
      pressOnRow(row(), "F2");
      typeIn(renameField()!, "Jump host");
      keyDown(renameField()!, "Escape");
      expect(renameField()).toBeNull();
      expect(mockedRename).not.toHaveBeenCalled();
      expect(row().textContent).toContain("Bastion");
    });

    it("refuses a name another credential has, under the field", async () => {
      mockedList.mockResolvedValue([BASTION, DEPLOY]);
      await render("master_password");
      pressOnRow(row(), "F2");
      typeIn(renameField()!, "deploy KEY");
      keyDown(renameField()!, "Enter");
      expect(mockedRename).not.toHaveBeenCalled();
      expect(query("inline-rename-error")?.textContent).toBe(
        "A shared credential named “deploy KEY” already exists."
      );
    });

    it("deletes with the Delete key through the shared confirmation, always asking", async () => {
      mockedDelete.mockResolvedValue(undefined);
      mockedList.mockResolvedValue([DEPLOY]);
      await render("master_password");
      pressOnRow(row("nc-2"), "Delete");
      await act(async () => await Promise.resolve());
      const dialog = query("confirm-delete-dialog");
      expect(dialog?.textContent).toContain("Delete shared credential “Deploy key”?");
      expect(dialog?.textContent).toContain("The saved secret is deleted. This cannot be undone.");
      // No Undo, so no "Don't ask again".
      expect(dialog?.textContent).not.toMatch(/ask again/i);
      await click("confirm-delete-confirm");
      expect(mockedDelete).toHaveBeenCalledWith("nc-2");
    });
  });

  it("names a taken name without case", () => {
    const entries = [BASTION, DEPLOY];
    expect(sharedCredentialNameError(entries, "nc-1", "Deploy Key")).not.toBeNull();
    expect(sharedCredentialNameError(entries, "nc-1", "bastion")).toBeNull();
    expect(sharedCredentialNameError(entries, "nc-1", "Fresh")).toBeNull();
  });
});
