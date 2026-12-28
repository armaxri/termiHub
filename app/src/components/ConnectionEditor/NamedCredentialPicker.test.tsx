import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import { useAppStore } from "@/store/appStore";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { settingAnchor } from "@/components/Settings/settingsAnchors";

vi.mock("@/services/namedCredentials", () => ({
  listNamedCredentials: vi.fn(),
  createNamedCredential: vi.fn(),
  rotateNamedCredential: vi.fn(),
  isNamedCredentialError: () => false,
  NAMED_CREDENTIALS_CHANGED_EVENT: "termihub:named-credentials-changed",
}));

import { createNamedCredential, listNamedCredentials } from "@/services/namedCredentials";
import { NamedCredentialPicker, showPasswordSourcePicker } from "./NamedCredentialPicker";

const mockedList = vi.mocked(listNamedCredentials);
const mockedCreate = vi.mocked(createNamedCredential);

function entry(
  id: string,
  name: string,
  kind: "password" | "key_passphrase"
): NamedCredentialEntry {
  return { credential: { id, name, kind, createdAt: "t" }, usages: [] };
}

const ENTRIES = [
  entry("nc-pw", "Bastion", "password"),
  entry("nc-key", "Deploy key", "key_passphrase"),
];

type StoreMode = "master_password" | "os_keychain" | "none";
type StoreState = "unlocked" | "locked" | "unavailable";

let container: HTMLDivElement;
let root: Root;
let requestUnlock: ReturnType<typeof vi.fn>;
let openSettingsTab: ReturnType<typeof vi.fn>;

function setStore(mode: StoreMode, status: StoreState = "unlocked") {
  useAppStore.setState({ credentialStoreStatus: { mode, status } });
}

async function render(authMethod: string, value: string | undefined, onChange = vi.fn()) {
  await act(async () => {
    root.render(
      <NamedCredentialPicker authMethod={authMethod} value={value} onChange={onChange} />
    );
  });
  return onChange;
}

function picker(): HTMLElement | null {
  return container.querySelector('[data-testid="named-credential-picker"]');
}

function openSelect(): HTMLElement[] {
  const trigger = container.querySelector(
    '[data-testid="named-credential-select"]'
  ) as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

async function choose(label: string) {
  const option = openSelect().find((o) => o.textContent === label);
  expect(option).toBeDefined();
  await act(async () => {
    option?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    option?.click();
  });
}

async function click(testId: string) {
  await act(async () => {
    byTestId(testId)!.click();
  });
}

/** Fill in and submit the shared create dialog. */
async function createInDialog(name: string) {
  typeInto("shared-credential-name", name);
  typeInto("shared-credential-secret", "s3cret");
  typeInto("shared-credential-confirm", "s3cret");
  await click("shared-credential-submit");
}

describe("NamedCredentialPicker (#3557)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    requestUnlock = vi.fn(async () => true);
    openSettingsTab = vi.fn();
    useAppStore.setState({ requestUnlock, openSettingsTab } as never);
    setStore("os_keychain");
    mockedList.mockResolvedValue(ENTRIES);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers only credentials of the kind the auth method needs, then New…", async () => {
    await render("password", undefined);
    const labels = openSelect().map((o) => o.textContent);
    expect(labels).toEqual(["This connection's password", "Bastion", "New shared credential…"]);
  });

  it("offers key passphrase credentials for key auth", async () => {
    await render("key", undefined);
    const labels = openSelect().map((o) => o.textContent);
    expect(labels).toEqual([
      "This connection's passphrase",
      "Deploy key",
      "New shared credential…",
    ]);
  });

  it("renders nothing for an auth method that uses no secret", async () => {
    await render("agent", undefined);
    expect(picker()).toBeNull();
    expect(byTestId("named-credential-offer")).toBeNull();
  });

  it("maps choosing the connection's own secret back to undefined", async () => {
    const onChange = await render("password", "nc-pw");
    await choose("This connection's password");
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("warns when the referenced credential no longer exists", async () => {
    await render("password", "nc-gone");
    expect(picker()?.textContent).toContain("no longer exists");
    expect(picker()?.textContent).toContain("Missing shared credential");
  });

  describe("New shared credential… (#9757)", () => {
    it("opens the shared create dialog with the kind preset, and selects what it creates", async () => {
      mockedCreate.mockResolvedValue({
        id: "nc-new",
        name: "Jump",
        kind: "key_passphrase",
        createdAt: "t",
      });
      const onChange = await render("key", undefined);
      await choose("New shared credential…");

      expect(byTestId("shared-credential-dialog-title")?.textContent).toBe("New shared credential");
      expect(byTestId("shared-credential-kind")?.textContent).toContain("SSH key passphrase");
      // Choosing the entry itself changes nothing until the dialog creates one.
      expect(onChange).not.toHaveBeenCalled();

      await createInDialog("Jump");
      expect(mockedCreate).toHaveBeenCalledWith("Jump", "key_passphrase", "s3cret");
      expect(onChange).toHaveBeenCalledWith("nc-new");
      expect(byTestId("shared-credential-dialog-title")).toBeNull();
    });

    it("keeps the selection when the dialog is cancelled", async () => {
      const onChange = await render("password", "nc-pw");
      await choose("New shared credential…");
      const cancel = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent === "Cancel"
      );
      await act(async () => cancel!.click());
      expect(byTestId("shared-credential-dialog-title")).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
      expect(byTestId("named-credential-select")?.textContent).toContain("Bastion");
    });

    it("asks to unlock a locked store first, and opens nothing if that is dismissed", async () => {
      setStore("master_password", "locked");
      requestUnlock.mockResolvedValue(false);
      await render("password", undefined);
      await choose("New shared credential…");
      expect(requestUnlock).toHaveBeenCalledTimes(1);
      expect(byTestId("shared-credential-dialog-title")).toBeNull();
    });

    it("opens the dialog once a locked store is unlocked", async () => {
      setStore("master_password", "locked");
      await render("password", undefined);
      await choose("New shared credential…");
      expect(requestUnlock).toHaveBeenCalledTimes(1);
      expect(byTestId("shared-credential-dialog-title")).not.toBeNull();
    });

    it("is not offered while passwords are not saved", async () => {
      setStore("none");
      await render("password", "nc-pw");
      const labels = openSelect().map((o) => o.textContent);
      expect(labels).not.toContain("New shared credential…");
    });
  });

  describe("with no matching shared credential (#9757)", () => {
    beforeEach(() => {
      mockedList.mockResolvedValue([entry("nc-key", "Deploy key", "key_passphrase")]);
    });

    it("hides the source picker but keeps a way to create one", async () => {
      const onChange = vi.fn();
      mockedCreate.mockResolvedValue({
        id: "nc-new",
        name: "Bastion",
        kind: "password",
        createdAt: "t",
      });
      await render("password", undefined, onChange);
      expect(picker()).toBeNull();
      expect(byTestId("named-credential-offer")).not.toBeNull();

      await click("named-credential-offer-new");
      expect(byTestId("shared-credential-kind")?.textContent).toContain("Password");
      await createInDialog("Bastion");
      expect(onChange).toHaveBeenCalledWith("nc-new");
    });

    it("links the hint to Settings ▸ Passwords ▸ Shared credentials", async () => {
      await render("password", undefined);
      await click("named-credential-settings-link");
      expect(openSettingsTab).toHaveBeenCalledWith({
        category: "security",
        section: settingAnchor("sharedCredentials"),
      });
    });

    it("shows nothing while passwords are not saved", async () => {
      setStore("none");
      await render("password", undefined);
      expect(picker()).toBeNull();
      expect(byTestId("named-credential-offer")).toBeNull();
    });
  });

  it("links the selected credential's hint to Settings ▸ Passwords", async () => {
    await render("password", "nc-pw");
    expect(picker()?.textContent).toContain("Settings ▸ Passwords");
    await click("named-credential-settings-link");
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "security",
      section: settingAnchor("sharedCredentials"),
    });
  });
});

describe("showPasswordSourcePicker", () => {
  it("shows the picker once a matching credential exists or one is selected", () => {
    expect(showPasswordSourcePicker({ matchingCount: 1, value: undefined })).toBe(true);
    expect(showPasswordSourcePicker({ matchingCount: 0, value: "nc-gone" })).toBe(true);
  });

  it("hides it while there is none to choose and none selected", () => {
    expect(showPasswordSourcePicker({ matchingCount: 0, value: undefined })).toBe(false);
  });
});
