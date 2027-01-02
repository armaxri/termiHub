import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import type { StorageChoiceOutcome } from "@/store/slices/credentialStoreSlice";
import type { CredentialStorageMode, CredentialStoreStatusInfo } from "@/types/credential";
import { CredentialStorageChooser } from "./CredentialStorageChooser";
import { expectedStorageCards, readStorageCards } from "@/test/credentialStorageCards";
import { pressRadioArrow } from "@/test/radioKeyboard";
import {
  MASTER_PASSWORD_NOT_RECOVERABLE_TEXT,
  PORTABLE_SYSTEM_STORE_NOTE,
  systemStoreUnreachableText,
} from "@/utils/credentialStorageCopy";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { ...actual.toast, success: vi.fn() },
  };
});

import { toast } from "@/components/ui";

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;
/** The store mode the fake backend reports; switched by `switch_credential_store`. */
let backendMode: CredentialStorageMode;
let switchSucceeds: boolean;
/** What the fake backend's probe says about the system store (#9477). */
let reachable: boolean | undefined;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
    input,
    value
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const status = (mode: CredentialStorageMode, chosen: boolean): CredentialStoreStatusInfo => ({
  mode,
  status: mode === "none" ? "unavailable" : "unlocked",
  storageChosen: chosen,
  // Like the backend: reported only before a choice, and only when probed.
  ...(chosen || reachable === undefined ? {} : { systemStoreReachable: reachable }),
});

function calls(cmd: string) {
  return mockedInvoke.mock.calls.filter((c) => c[0] === cmd);
}

/** Open the chooser the way a save flow does, and capture how it settles. */
async function openChooser(): Promise<{ outcome: () => StorageChoiceOutcome | undefined }> {
  let outcome: StorageChoiceOutcome | undefined;
  await act(async () => {
    void useAppStore
      .getState()
      .requestStorageChoice()
      .then((o) => {
        outcome = o;
      });
  });
  return { outcome: () => outcome };
}

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

describe("CredentialStorageChooser (#5187)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    reachable = undefined;
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ credentialStoreStatus: status("none", false) });
    backendMode = "none";
    switchSucceeds = true;
    mockedInvoke.mockImplementation((cmd, args) => {
      switch (cmd) {
        case "switch_credential_store": {
          const mode = (args as { newMode: CredentialStorageMode }).newMode;
          if (switchSucceeds) backendMode = mode;
          return Promise.resolve({
            status: switchSucceeds ? "success" : "failed",
            migratedCount: 0,
            failedCount: 0,
            warnings: switchSucceeds ? [] : ["The OS keychain is not available."],
            removedCount: 0,
            remaining: [],
            rolledBack: !switchSucceeds,
          });
        }
        case "get_credential_store_status":
          return Promise.resolve(status(backendMode, backendMode !== "none"));
        case "mark_credential_storage_chosen":
          return Promise.resolve(status(backendMode, true));
        default:
          return Promise.resolve(undefined);
      }
    });
    act(() => {
      root.render(<CredentialStorageChooser />);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("is closed until a save flow asks", () => {
    expect(query("credential-storage-chooser")).toBeNull();
  });

  it("pre-selects the OS keychain and points to the setting", async () => {
    await openChooser();

    expect(query("credential-storage-chooser")).not.toBeNull();
    expect(
      query("credential-storage-chooser-option-os_keychain")?.getAttribute("aria-checked")
    ).toBe("true");
    expect(
      query("credential-storage-chooser-option-master_password")?.getAttribute("aria-checked")
    ).toBe("false");
    expect(query("credential-storage-chooser-options")?.textContent).toContain(
      "It may ask for its own password"
    );
    expect(query("credential-storage-chooser-options")?.textContent).toContain(
      "Backup & restore moves them to another computer."
    );
    expect(query("credential-storage-chooser-change-later")?.textContent).toContain(
      "Settings ▸ Passwords"
    );
  });

  it("keeps the installed default: system store badged, no portable note (#7200)", async () => {
    await openChooser();

    expect(query("credential-storage-chooser-option-os_keychain-badge")?.textContent).toBe(
      "Recommended"
    );
    expect(query("credential-storage-chooser-option-master_password-badge")).toBeNull();
    expect(query("credential-storage-chooser-option-os_keychain-note")).toBeNull();
  });

  describe("portable mode (#7200)", () => {
    beforeEach(() => {
      act(() => {
        useAppStore.setState({ isPortableMode: true });
      });
    });

    it("pre-selects and recommends Master password", async () => {
      await openChooser();

      expect(
        query("credential-storage-chooser-option-master_password")?.getAttribute("aria-checked")
      ).toBe("true");
      expect(
        query("credential-storage-chooser-option-os_keychain")?.getAttribute("aria-checked")
      ).toBe("false");
      expect(query("credential-storage-chooser-option-master_password-badge")?.textContent).toBe(
        "Recommended"
      );
      expect(query("credential-storage-chooser-option-os_keychain-badge")).toBeNull();
    });

    it("says under the system store that it stays on this computer", async () => {
      await openChooser();

      const note = query("credential-storage-chooser-option-os_keychain-note");
      expect(note?.textContent).toContain(PORTABLE_SYSTEM_STORE_NOTE);
      expect(query("credential-storage-chooser-option-master_password-note")).toBeNull();
      // Part of the card's accessible description, so a screen reader hears it.
      const card = query("credential-storage-chooser-option-os_keychain")!;
      const descId = card.getAttribute("aria-describedby")!.split(" ")[0];
      expect(document.getElementById(descId)?.textContent).toContain(PORTABLE_SYSTEM_STORE_NOTE);
    });

    it("Continue goes on to the vault step, not a system-store switch", async () => {
      await openChooser();
      await click("credential-storage-chooser-continue");

      expect(query("credential-storage-chooser-master-password-setup")).not.toBeNull();
      expect(calls("switch_credential_store")).toHaveLength(0);
    });

    it("still lets the user pick the system store", async () => {
      const { outcome } = await openChooser();
      await click("credential-storage-chooser-option-os_keychain");
      await click("credential-storage-chooser-continue");

      expect(calls("switch_credential_store")[0]?.[1]).toMatchObject({ newMode: "os_keychain" });
      expect(outcome()).toBe("os_keychain");
    });
  });

  describe("system store unreachable (#9477)", () => {
    beforeEach(() => {
      reachable = false;
      act(() => {
        useAppStore.setState({ credentialStoreStatus: status("none", false) });
      });
    });

    it("pre-selects and recommends Master password", async () => {
      await openChooser();

      expect(
        query("credential-storage-chooser-option-master_password")?.getAttribute("aria-checked")
      ).toBe("true");
      expect(
        query("credential-storage-chooser-option-os_keychain")?.getAttribute("aria-checked")
      ).toBe("false");
      expect(query("credential-storage-chooser-option-master_password-badge")?.textContent).toBe(
        "Recommended"
      );
      expect(query("credential-storage-chooser-option-os_keychain-badge")).toBeNull();
    });

    it("says under the system store why, in the shared note slot", async () => {
      await openChooser();

      const note = query("credential-storage-chooser-option-os_keychain-note");
      expect(note?.textContent).toContain(systemStoreUnreachableText());
      expect(note?.classList.contains("credential-storage-option__note")).toBe(true);
      expect(query("credential-storage-chooser-option-master_password-note")).toBeNull();
      // Still selectable: the card is not disabled.
      expect(query("credential-storage-chooser-option-os_keychain")?.hasAttribute("disabled")).toBe(
        false
      );
    });

    it("follows the status refreshed on open", async () => {
      // Startup saw a reachable store; the probe on open finds it gone.
      act(() => {
        useAppStore.setState({
          credentialStoreStatus: { ...status("none", false), systemStoreReachable: true },
        });
      });
      await openChooser();

      expect(calls("get_credential_store_status").length).toBeGreaterThan(0);
      expect(
        query("credential-storage-chooser-option-master_password")?.getAttribute("aria-checked")
      ).toBe("true");
    });

    it("fails Continue on the system store inline and stays open", async () => {
      const { outcome } = await openChooser();
      await click("credential-storage-chooser-option-os_keychain");
      await click("credential-storage-chooser-continue");

      expect(query("credential-storage-chooser-error")?.textContent).toContain(
        systemStoreUnreachableText()
      );
      expect(calls("switch_credential_store")).toHaveLength(0);
      expect(outcome()).toBeUndefined();
      expect(useAppStore.getState().storageChooserOpen).toBe(true);
    });

    it("switches once a fresh probe reaches the store again", async () => {
      const { outcome } = await openChooser();
      await click("credential-storage-chooser-option-os_keychain");
      reachable = true;
      await click("credential-storage-chooser-continue");

      expect(calls("switch_credential_store")[0]?.[1]).toMatchObject({ newMode: "os_keychain" });
      expect(outcome()).toBe("os_keychain");
    });
  });

  it("switches to the OS keychain on Continue and settles with it", async () => {
    const { outcome } = await openChooser();

    await click("credential-storage-chooser-continue");

    expect(calls("switch_credential_store").map((c) => c[1])).toEqual([
      { newMode: "os_keychain", masterPassword: null },
    ]);
    expect(outcome()).toBe("os_keychain");
    expect(useAppStore.getState().credentialStoreStatus?.mode).toBe("os_keychain");
    expect(useAppStore.getState().storageChooserOpen).toBe(false);
  });

  it("routes the master password choice into the setup and creates the vault", async () => {
    const { outcome } = await openChooser();

    await click("credential-storage-chooser-option-master_password");
    await click("credential-storage-chooser-continue");

    // Nothing is switched before the master password is set up.
    expect(calls("switch_credential_store")).toHaveLength(0);
    expect(query("credential-storage-chooser-master-password-setup")).not.toBeNull();

    await act(async () => {
      setInputValue(
        query("credential-storage-chooser-master-password-input") as HTMLInputElement,
        "correct horse"
      );
      setInputValue(
        query("credential-storage-chooser-master-password-confirm-input") as HTMLInputElement,
        "correct horse"
      );
    });
    await click("credential-storage-chooser-continue");

    expect(calls("switch_credential_store").map((c) => c[1])).toEqual([
      { newMode: "master_password", masterPassword: "correct horse" },
    ]);
    expect(outcome()).toBe("master_password");
  });

  it("says the master password is asked again after the auto-lock, not once per session (#10128)", async () => {
    await openChooser();
    await click("credential-storage-chooser-option-master_password");
    await click("credential-storage-chooser-continue");

    const body = query("credential-storage-chooser-body")!.textContent!;
    expect(body).not.toContain("once per session");
    expect(body).toContain(
      "asks for the master password when you start termiHub and again after 15 minutes without use"
    );
  });

  it("rejects a mismatched master password without switching", async () => {
    const { outcome } = await openChooser();
    await click("credential-storage-chooser-option-master_password");
    await click("credential-storage-chooser-continue");

    await act(async () => {
      setInputValue(
        query("credential-storage-chooser-master-password-input") as HTMLInputElement,
        "correct horse"
      );
      setInputValue(
        query("credential-storage-chooser-master-password-confirm-input") as HTMLInputElement,
        "wrong horse"
      );
    });
    // The checklist names the unmet match (#5825); Create vault stays disabled.
    expect(
      query("credential-storage-chooser-master-password-checklist-match")!.hasAttribute("data-met")
    ).toBe(false);
    await click("credential-storage-chooser-continue");

    expect(query("credential-storage-chooser-master-password-error")).toBeNull();
    expect(calls("switch_credential_store")).toHaveLength(0);
    expect(outcome()).toBeUndefined();
  });

  it("goes back from the master password setup to the choices", async () => {
    await openChooser();
    await click("credential-storage-chooser-option-master_password");
    await click("credential-storage-chooser-continue");

    await click("credential-storage-chooser-back");

    expect(query("credential-storage-chooser-options")).not.toBeNull();
  });

  it("puts Back alone at the left edge as a ghost, Cancel beside Create vault (#5825)", async () => {
    const { outcome } = await openChooser();
    await click("credential-storage-chooser-option-master_password");
    await click("credential-storage-chooser-continue");

    const [backBtn, cancelBtn, createBtn] = [
      "credential-storage-chooser-back",
      "credential-storage-chooser-cancel",
      "credential-storage-chooser-continue",
    ].map((id) => query(id)!);
    expect(backBtn.compareDocumentPosition(cancelBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(cancelBtn.compareDocumentPosition(createBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(backBtn.classList.contains("ui-btn--ghost")).toBe(true);
    // The shared footer lead (#9049): Back at the left edge, all three actions
    // direct children of the one footer row, so it never splits into groups.
    expect(backBtn.classList.contains("ui-modal__foot-lead")).toBe(true);
    const foot = backBtn.parentElement!;
    expect(foot.classList.contains("ui-modal__foot")).toBe(true);
    expect(cancelBtn.parentElement).toBe(foot);
    expect(createBtn.parentElement).toBe(foot);
    expect(createBtn.textContent).toBe("Set master password");

    await click("credential-storage-chooser-cancel");
    expect(outcome()).toBe("canceled");
    expect(calls("switch_credential_store")).toHaveLength(0);
  });

  it("records Don't save without switching any store", async () => {
    const { outcome } = await openChooser();

    await click("credential-storage-chooser-option-none");
    await click("credential-storage-chooser-continue");

    expect(calls("switch_credential_store")).toHaveLength(0);
    expect(calls("mark_credential_storage_chosen")).toHaveLength(1);
    expect(outcome()).toBe("none");
    expect(useAppStore.getState().credentialStoreStatus).toEqual(status("none", true));
  });

  it("labels the dismiss action by why the chooser opened (#5825)", async () => {
    await act(async () => {
      void useAppStore.getState().requestStorageChoice("save");
    });
    expect(query("credential-storage-chooser-cancel")!.textContent).toBe("Not for this connection");
    await click("credential-storage-chooser-cancel");

    await openChooser();
    expect(query("credential-storage-chooser-cancel")!.textContent).toBe("Cancel");
  });

  it("widens the dialog for the long dismiss label, so the footer stays one row (#9049)", async () => {
    await act(async () => {
      void useAppStore.getState().requestStorageChoice("save");
    });
    const dialog = () => query("credential-storage-chooser")!;
    expect(dialog().classList.contains("ui-modal--lg")).toBe(true);
    await click("credential-storage-chooser-cancel");

    await openChooser();
    expect(dialog().classList.contains("ui-modal--lg")).toBe(false);
  });

  it("the × dismisses like the dismiss action: canceled, no toast (#5825)", async () => {
    let outcome: StorageChoiceOutcome | undefined;
    await act(async () => {
      void useAppStore
        .getState()
        .requestStorageChoice("save")
        .then((o) => {
          outcome = o;
        });
    });
    await click("modal-close");
    expect(outcome).toBe("canceled");
    expect(calls("switch_credential_store")).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("cancel chooses nothing and saves nothing", async () => {
    const { outcome } = await openChooser();

    await click("credential-storage-chooser-cancel");

    expect(outcome()).toBe("canceled");
    expect(calls("switch_credential_store")).toHaveLength(0);
    expect(calls("mark_credential_storage_chosen")).toHaveLength(0);
    expect(useAppStore.getState().credentialStoreStatus).toEqual(status("none", false));
  });

  it("stays open with the error when the store cannot be set up", async () => {
    switchSucceeds = false;
    const { outcome } = await openChooser();

    await click("credential-storage-chooser-continue");

    expect(query("credential-storage-chooser-error")?.textContent).toContain(
      "The OS keychain is not available."
    );
    expect(outcome()).toBeUndefined();
    expect(useAppStore.getState().storageChooserOpen).toBe(true);
  });

  it("opens fresh on the OS keychain the next time", async () => {
    await openChooser();
    await click("credential-storage-chooser-option-none");
    await click("credential-storage-chooser-cancel");

    await openChooser();

    expect(
      query("credential-storage-chooser-option-os_keychain")?.getAttribute("aria-checked")
    ).toBe("true");
  });

  async function pressEnter(el: Element) {
    await act(async () => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  }

  it("renders the shared option list Settings ▸ Passwords shows too (#5553)", async () => {
    await openChooser();
    expect(readStorageCards(query("credential-storage-chooser-options")!)).toEqual(
      expectedStorageCards()
    );
  });

  describe("keyboard (#5550)", () => {
    it("opens with focus on the selected option, not the close button", async () => {
      await openChooser();
      expect(document.activeElement).toBe(query("credential-storage-chooser-option-os_keychain"));
      expect(document.activeElement).not.toBe(query("modal-close"));
    });

    it("Enter on the selected option accepts it", async () => {
      const { outcome } = await openChooser();

      await pressEnter(document.activeElement!);

      expect(calls("switch_credential_store").map((c) => c[1])).toEqual([
        { newMode: "os_keychain", masterPassword: null },
      ]);
      expect(outcome()).toBe("os_keychain");
    });

    it("Enter on Master password moves on to the vault step", async () => {
      await openChooser();
      await click("credential-storage-chooser-option-master_password");

      await pressEnter(query("credential-storage-chooser-option-master_password")!);

      expect(query("credential-storage-chooser-master-password-setup")).not.toBeNull();
      expect(calls("switch_credential_store")).toHaveLength(0);
    });

    it("Enter in the confirmation field creates the vault", async () => {
      const { outcome } = await openChooser();
      await click("credential-storage-chooser-option-master_password");
      await click("credential-storage-chooser-continue");
      const confirm = query(
        "credential-storage-chooser-master-password-confirm-input"
      ) as HTMLInputElement;
      await act(async () => {
        setInputValue(
          query("credential-storage-chooser-master-password-input") as HTMLInputElement,
          "correct horse"
        );
        setInputValue(confirm, "correct horse");
      });

      await pressEnter(confirm);

      expect(outcome()).toBe("master_password");
    });
  });

  describe("primary action style (#5551)", () => {
    const primary = () => query("credential-storage-chooser-continue")!;

    it("keeps one filled primary look across Continue, Create vault and Back", async () => {
      await openChooser();
      expect(primary().className).toContain("ui-btn--primary");

      await click("credential-storage-chooser-option-master_password");
      await click("credential-storage-chooser-continue");
      expect(primary().textContent).toBe("Set master password");
      expect(primary().className).toContain("ui-btn--primary");
      expect(primary().className).not.toContain("ui-btn--success");

      await click("credential-storage-chooser-back");
      expect(primary().textContent).toBe("Continue");
      expect(primary().className).toContain("ui-btn--primary");
      expect(primary().className).not.toContain("ui-btn--success");
    });
  });

  describe("master password fields (#5552)", () => {
    async function openVaultStep() {
      await openChooser();
      await click("credential-storage-chooser-option-master_password");
      await click("credential-storage-chooser-continue");
    }
    const input = (suffix: string) =>
      query(`credential-storage-chooser-master-password-${suffix}`) as HTMLInputElement;

    it("labels both fields persistently instead of with placeholders", async () => {
      await openVaultStep();
      for (const [suffix, label] of [
        ["input", "New master password"],
        ["confirm-input", "Confirm master password"],
      ]) {
        const el = input(suffix);
        expect(el.getAttribute("placeholder")).toBeNull();
        expect(document.querySelector(`label[for="${el.id}"]`)?.textContent).toBe(label);
      }
    });

    it("shows one live checklist under the second field, linked to both (#5825)", async () => {
      await openVaultStep();
      const list = query("credential-storage-chooser-master-password-checklist")!;
      const length = query("credential-storage-chooser-master-password-checklist-length")!;
      const match = query("credential-storage-chooser-master-password-checklist-match")!;
      expect(length.textContent).toContain("At least 8 characters");
      expect(match.textContent).toContain("Passwords match");
      expect(input("input").getAttribute("aria-describedby")).toBe(list.id);
      expect(input("confirm-input").getAttribute("aria-describedby")).toBe(list.id);
      // It sits under the confirmation, not under the first field.
      expect(
        query("credential-storage-chooser-master-password-confirm-field")!.compareDocumentPosition(
          list
        ) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(query("credential-storage-chooser-master-password-hint")).toBeNull();
      expect(length.hasAttribute("data-met")).toBe(false);
      expect(match.hasAttribute("data-met")).toBe(false);

      await act(async () => setInputValue(input("input"), "correct horse"));
      expect(length.hasAttribute("data-met")).toBe(true);
      expect(match.hasAttribute("data-met")).toBe(false);

      await act(async () => setInputValue(input("confirm-input"), "correct horse"));
      expect(match.hasAttribute("data-met")).toBe(true);
      expect(match.textContent).toContain("(done)");
    });

    it("rates the master password with the shared strength meter (#9317)", async () => {
      await openVaultStep();
      expect(query("credential-storage-chooser-master-password-strength")).toBeNull();
      await act(async () => {
        setInputValue(input("input"), "Password1");
        setInputValue(input("confirm-input"), "Password1");
      });
      // Advice only: a weak 8+ character password reads weak and still passes the rules.
      expect(query("credential-storage-chooser-master-password-strength")?.dataset.strength).toBe(
        "weak"
      );
      expect(
        query("credential-storage-chooser-master-password-checklist-length")!.hasAttribute(
          "data-met"
        )
      ).toBe(true);
      expect(
        query("credential-storage-chooser-master-password-checklist-match")!.hasAttribute(
          "data-met"
        )
      ).toBe(true);
      await act(async () => setInputValue(input("input"), "correct horse battery staple"));
      expect(query("credential-storage-chooser-master-password-strength")?.dataset.strength).toBe(
        "strong"
      );
    });

    it("says a mismatch through the checklist, not a second error line", async () => {
      await openVaultStep();
      await act(async () => {
        setInputValue(input("input"), "correct horse");
        setInputValue(input("confirm-input"), "correct cow");
      });
      expect(query("credential-storage-chooser-master-password-mismatch")).toBeNull();
      expect(
        query("credential-storage-chooser-master-password-checklist-match")!.textContent
      ).toContain("(not yet)");
    });
  });

  describe("polish (#5560)", () => {
    const MODES = ["os_keychain", "master_password", "none"] as const;
    const option = (mode: string) => query(`credential-storage-chooser-option-${mode}`)!;

    it("calls out that a master password cannot be recovered, above the inputs", async () => {
      await openChooser();
      await click("credential-storage-chooser-option-master_password");
      await click("credential-storage-chooser-continue");

      const warning = query("credential-storage-chooser-master-password-warning")!;
      expect(warning.getAttribute("role")).toBe("note");
      expect(warning.textContent).toBe(MASTER_PASSWORD_NOT_RECOVERABLE_TEXT);
      expect(warning.getAttribute("data-tone")).toBe("warning");
      expect(warning.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
      // Not buried in the grey description any more; it leads the inputs.
      const setup = query("credential-storage-chooser-master-password-setup")!;
      const passwordField = query("credential-storage-chooser-master-password-field")!;
      expect(setup.firstElementChild).toBe(warning);
      expect(
        warning.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(document.querySelector(".credential-storage-chooser__text")?.textContent).not.toMatch(
        /cannot be recovered/
      );
    });

    it("gives every option its own icon", async () => {
      await openChooser();
      const icons = MODES.map((mode) =>
        query(`credential-storage-chooser-option-${mode}-icon`)!.getAttribute("class")
      );
      expect(new Set(icons).size).toBe(MODES.length);
      for (const mode of MODES) {
        const icon = query(`credential-storage-chooser-option-${mode}-icon`)!;
        expect(icon.getAttribute("aria-hidden")).toBe("true");
        expect(icon.getAttribute("data-icon")).toBe(mode);
      }
    });

    it("marks every option with a radio mark and exposes radio semantics", async () => {
      await openChooser();
      for (const mode of MODES) {
        const card = option(mode);
        expect(card.getAttribute("role")).toBe("radio");
        const mark = card.querySelector(".ui-radio-card__mark");
        expect(mark).not.toBeNull();
        expect(mark!.getAttribute("aria-hidden")).toBe("true");
      }
      expect(option("os_keychain").getAttribute("aria-checked")).toBe("true");
      expect(option("os_keychain").getAttribute("data-state")).toBe("checked");
    });

    it("moves the selection with the arrow keys", async () => {
      await openChooser();
      await pressRadioArrow(option("os_keychain"), "ArrowDown");
      expect(document.activeElement).toBe(option("master_password"));
      expect(option("master_password").getAttribute("aria-checked")).toBe("true");
      expect(option("os_keychain").getAttribute("aria-checked")).toBe("false");

      await pressRadioArrow(option("master_password"), "ArrowDown");
      expect(option("none").getAttribute("aria-checked")).toBe("true");
    });

    it("lets the body shrink to each step's content (#5630)", async () => {
      // jsdom has no layout: the choose step measures 400px, the vault step 260px.
      const spy = vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function (this: HTMLElement) {
          if (this.dataset.testid !== "credential-storage-chooser-body") return 0;
          return this.querySelector('[role="radiogroup"]') ? 400 : 260;
        });
      try {
        await openChooser();
        const body = () => query("credential-storage-chooser-body")!;
        await click("credential-storage-chooser-option-master_password");
        await click("credential-storage-chooser-continue");
        expect(query("credential-storage-chooser-master-password-setup")).not.toBeNull();
        // No min-height carried over from the taller choose step: no empty band
        // above the footer.
        expect(body().style.minHeight).toBe("");
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("states (#5630)", () => {
    const option = (mode: string) => query(`credential-storage-chooser-option-${mode}`)!;
    const createVault = () => query("credential-storage-chooser-continue") as HTMLButtonElement;
    const input = (suffix: string) =>
      query(`credential-storage-chooser-master-password-${suffix}`) as HTMLInputElement;
    async function openVaultStep() {
      const opened = await openChooser();
      await click("credential-storage-chooser-option-master_password");
      await click("credential-storage-chooser-continue");
      return opened;
    }

    it("moves focus with the selection, so only one card is emphasised", async () => {
      await openChooser();
      expect(document.activeElement).toBe(option("os_keychain"));

      await click("credential-storage-chooser-option-master_password");

      expect(option("master_password").getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement).toBe(option("master_password"));
      const checked = document.querySelectorAll('[role="radio"][data-state="checked"]');
      expect(checked).toHaveLength(1);
    });

    it("keeps Create vault disabled until both fields are valid and match", async () => {
      await openVaultStep();
      expect(createVault().textContent).toBe("Set master password");
      expect(createVault().disabled).toBe(true);

      await act(async () => setInputValue(input("input"), "correct horse"));
      expect(createVault().disabled).toBe(true);

      await act(async () => setInputValue(input("confirm-input"), "correct cow"));
      expect(createVault().disabled).toBe(true);

      await act(async () => setInputValue(input("confirm-input"), "correct horse"));
      expect(createVault().disabled).toBe(false);

      await act(async () => setInputValue(input("input"), "short"));
      expect(createVault().disabled).toBe(true);
    });

    it("Enter on an empty vault step does nothing", async () => {
      const { outcome } = await openVaultStep();
      await act(async () => {
        input("input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(calls("switch_credential_store")).toHaveLength(0);
      expect(outcome()).toBeUndefined();
    });

    it("spaces the warning and the field groups with the body's rhythm", async () => {
      await openVaultStep();
      const setup = query("credential-storage-chooser-master-password-setup")!;
      expect(setup.classList.contains("credential-storage-chooser__setup")).toBe(true);
    });

    it("confirms no choice with a toast: the save control names it in place (#5825)", async () => {
      const { outcome } = await openChooser();
      await click("credential-storage-chooser-continue");
      expect(outcome()).toBe("os_keychain");
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("does not toast when the store could not be set up", async () => {
      switchSucceeds = false;
      await openChooser();
      await click("credential-storage-chooser-continue");
      expect(toast.success).not.toHaveBeenCalled();
    });
  });
});
