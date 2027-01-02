import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { PasswordPromptAnswer } from "@/store/slices/passwordPromptSlice";
import { savedSecretRejectedNotice } from "@/utils/authRejectionNotice";
import { PasswordPrompt } from "./PasswordPrompt";
import { tooltipOf } from "@/test/tooltip";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function render() {
  act(() => {
    root.render(<PasswordPrompt />);
  });
}

/** Type into the prompt's field: an empty one never submits (#9018). */
function typeSecret(value: string) {
  const input = query("password-prompt-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The visible label text of an input (its `<label for>`). */
function labelOf(input: Element | null): string | null | undefined {
  if (!input) return undefined;
  return document.querySelector(`label[for="${input.id}"]`)?.textContent;
}

describe("PasswordPrompt", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("does not render when closed", () => {
    render();
    expect(query("password-prompt-input")).toBeNull();
  });

  it("renders input and buttons when open", async () => {
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    expect(query("password-prompt-input")).not.toBeNull();
    expect(query("password-prompt-connect")).not.toBeNull();
    expect(query("password-prompt-cancel")).not.toBeNull();
  });

  it("renders the description and input as separate blocks in one stack (#4710)", async () => {
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    const body = query("password-prompt-body");
    expect(body?.classList.contains("password-prompt__body")).toBe(true);
    expect(query("password-prompt-description")!.parentElement).toBe(body);
    expect(query("password-prompt-input")!.closest(".ui-field")!.parentElement).toBe(body);
  });

  it("labels the prompt as a password by default", async () => {
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    expect(document.querySelector(".ui-modal__title")?.textContent).toBe("SSH password");
    expect(query("password-prompt-description")?.textContent).toContain(
      "Enter password for alice@example.com"
    );
    expect(query("password-prompt-input")?.hasAttribute("placeholder")).toBe(false);
    expect(labelOf(query("password-prompt-input"))).toBe("SSH password");
  });

  it("labels the prompt as a key passphrase when kind is key_passphrase", async () => {
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice", "", "key_passphrase");
    });
    render();

    // The prompt must not call a key passphrase the account "SSH password".
    expect(document.querySelector(".ui-modal__title")?.textContent).toBe("SSH key passphrase");
    expect(query("password-prompt-description")?.textContent).toContain("passphrase");
    expect(query("password-prompt-input")?.hasAttribute("placeholder")).toBe(false);
    expect(labelOf(query("password-prompt-input"))).toBe("SSH key passphrase");
  });

  it("labels the save checkbox for the passphrase case", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice", "", "key_passphrase");
    });
    render();

    const checkbox = query("password-prompt-save-checkbox");
    expect(checkbox?.getAttribute("aria-label")).toBe("Save passphrase");
  });

  it.each([
    { saveDefault: undefined, checked: "true" },
    { saveDefault: true, checked: "true" },
    { saveDefault: false, checked: "false" },
  ])(
    "starts the save box as the request's saveDefault ($saveDefault) (#6963)",
    async ({ saveDefault, checked }) => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      });
      await act(async () => {
        useAppStore
          .getState()
          .requestPassword(
            "example.com",
            "alice",
            "",
            "password",
            saveDefault === undefined ? {} : { saveDefault }
          );
      });
      render();

      const checkbox = query("password-prompt-save-checkbox");
      const state = checkbox?.getAttribute("aria-checked") ?? checkbox?.getAttribute("data-state");
      expect(state === "checked" ? "true" : state).toBe(checked);
    }
  );

  it("submits shouldSave false when an unticked-by-default box is left alone (#6963)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    let answer: PasswordPromptAnswer | null = null;
    await act(async () => {
      void useAppStore
        .getState()
        .requestPassword("example.com", "alice", "", "password", { saveDefault: false })
        .then((a) => {
          answer = a;
        });
    });
    render();
    await act(async () => {
      useAppStore.getState().submitPassword("pw", false);
    });
    expect(answer).toEqual({ password: "pw", shouldSave: false });
  });

  it("renders no notice for an ordinary prompt", async () => {
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    expect(query("password-prompt-notice")).toBeNull();
  });

  it("renders the re-prompt notice when requestPassword carries one", async () => {
    await act(async () => {
      useAppStore
        .getState()
        .requestPassword("example.com", "alice", "Saved password was rejected — please re-enter.");
    });
    render();

    const notice = query("password-prompt-notice");
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("Saved password was rejected");
    expect(query("password-prompt-notice-details")).toBeNull();
  });

  it("puts the notice's fix under it and cancels the prompt before running it (#9754)", async () => {
    const onSelect = vi.fn();
    let answer: PasswordPromptAnswer | null | undefined;
    await act(async () => {
      void useAppStore
        .getState()
        .requestPassword(
          "example.com",
          "alice",
          "This connection uses a shared credential that no longer exists.",
          "password",
          { noticeAction: { label: "Edit connection", onSelect, testId: "edit" } }
        )
        .then((a) => (answer = a));
    });
    render();

    const button = query("password-prompt-notice-action-edit") as HTMLButtonElement;
    expect(button.textContent).toBe("Edit connection");
    expect(query("password-prompt-notice")?.contains(button)).toBe(true);
    await act(async () => {
      button.click();
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(answer).toBeNull();
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
  });

  it("shows no notice action without one", async () => {
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice", "Rejected.");
    });
    render();

    expect(document.querySelector('[data-testid^="password-prompt-notice-action"]')).toBeNull();
  });

  it("keeps a store's technical reason behind a collapsed Details (#7183)", async () => {
    await act(async () => {
      useAppStore
        .getState()
        .requestPassword(
          "example.com",
          "alice",
          "termiHub couldn't read the saved password from the macOS Keychain: access was denied.",
          "password",
          { noticeDetails: "PlatformFailure, OSStatus -25293 errSecAuthFailed" }
        );
    });
    render();

    expect(query("password-prompt-notice")?.textContent).not.toContain("OSStatus");
    const details = query("password-prompt-notice-details") as HTMLDetailsElement;
    expect(details.tagName).toBe("DETAILS");
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("Details");
    expect(details.textContent).toContain("OSStatus -25293 errSecAuthFailed");
  });

  it("shows one storage-off line with a real link when storage is off (#5186, #5838)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    // #5838: no disabled box, no separate sentence and action: one line.
    expect(query("password-prompt-save-checkbox")).toBeNull();
    const line = query("password-prompt-storage-off")!;
    expect(line.textContent).toBe("Passwords aren't saved. Turn on saving…");
    const link = query("password-prompt-enable-storage")!;
    expect(line.contains(link)).toBe(true);
    expect(link.tagName).toBe("BUTTON");
    expect(link.className).toBe("password-prompt__link");
    expect(link.textContent).toBe("Turn on saving…");
    // The success-only hint belongs to an active store, not this row.
    expect(query("password-prompt-save-hint")).toBeNull();
    expect(document.body.textContent).not.toMatch(/master password/i);
  });

  it("opens Settings ▸ Passwords and cancels the prompt from the enable action (#5186)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    let answer: PasswordPromptAnswer | null | undefined;
    await act(async () => {
      void useAppStore
        .getState()
        .requestPassword("example.com", "alice")
        .then((a) => {
          answer = a;
        });
    });
    render();

    await act(async () => {
      query("password-prompt-enable-storage")!.click();
    });

    expect(answer).toBeNull();
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(useAppStore.getState().pendingSettingsCategory).toBe("security");
  });

  it("submits without saving when storage is off (#5186)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    let answer: PasswordPromptAnswer | null | undefined;
    await act(async () => {
      void useAppStore
        .getState()
        .requestPassword("example.com", "alice")
        .then((a) => {
          answer = a;
        });
    });
    render();
    const input = query("password-prompt-input") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "pw");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      query("password-prompt-connect")!.click();
    });

    expect(answer).toEqual({ password: "pw", shouldSave: false });
  });

  it("shows no save row at all when the caller never saves, even with storage off", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    await act(async () => {
      useAppStore
        .getState()
        .requestPassword("example.com", "alice", "", "password", { allowSave: false });
    });
    render();

    expect(query("password-prompt-save-checkbox")).toBeNull();
    expect(query("password-prompt-enable-storage")).toBeNull();
  });

  it("shows save checkbox pre-checked when credential store is active", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    const checkbox = query("password-prompt-save-checkbox");
    expect(checkbox).not.toBeNull();
    // Migrated to the shared Checkbox primitive (Radix): role=checkbox button
    // exposing aria-checked rather than a native input .checked.
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");
  });

  it("shows save checkbox pre-checked for master_password mode", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    await act(async () => {
      useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();

    const checkbox = query("password-prompt-save-checkbox");
    expect(checkbox).not.toBeNull();
    // Migrated to the shared Checkbox primitive (Radix): role=checkbox button
    // exposing aria-checked rather than a native input .checked.
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");
  });

  it("answers shouldSave=true when submitting with checkbox checked (#4474)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    const promise = useAppStore.getState().requestPassword("example.com", "alice");
    // Simulate submit with shouldSave=true (checkbox is checked by default when store is active)
    act(() => {
      useAppStore.getState().submitPassword("secret", true);
    });

    await expect(promise).resolves.toEqual({ password: "secret", shouldSave: true });
  });

  it("answers shouldSave=false when submitting with checkbox unchecked (#4474)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    const promise = useAppStore.getState().requestPassword("example.com", "alice");
    act(() => {
      useAppStore.getState().submitPassword("secret", false);
    });

    await expect(promise).resolves.toEqual({ password: "secret", shouldSave: false });
  });

  it("resolves the requestPassword promise with the entered password", async () => {
    const promise = useAppStore.getState().requestPassword("example.com", "alice");
    act(() => {
      useAppStore.getState().submitPassword("my-secret", false);
    });

    const result = await promise;
    expect(result?.password).toBe("my-secret");
  });

  it("resolves requestPassword with null on dismiss", async () => {
    const promise = useAppStore.getState().requestPassword("example.com", "alice");
    act(() => {
      useAppStore.getState().dismissPasswordPrompt();
    });

    const result = await promise;
    expect(result).toBeNull();
  });

  it("hides the save checkbox when the caller disallows saving (#3316)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    await act(async () => {
      useAppStore
        .getState()
        .requestPassword("example.com", "alice", "", "password", { allowSave: false });
    });
    render();

    expect(query("password-prompt-input")).not.toBeNull();
    expect(query("password-prompt-save-checkbox")).toBeNull();
    expect(query("password-prompt-save-label")).toBeNull();
  });

  it("submits without saving from a prompt that disallows saving (#3316)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    let resolved: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
    await act(async () => {
      resolved = useAppStore
        .getState()
        .requestPassword("example.com", "alice", "", "password", { allowSave: false });
    });
    render();

    typeSecret("pw");
    act(() => {
      query("password-prompt-connect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await expect(resolved).resolves.toEqual({ password: "pw", shouldSave: false });
  });

  describe("rejected saved secret (#5156)", () => {
    function typePassword(value: string) {
      const input = query("password-prompt-input") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    beforeEach(() => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      });
    });

    it("offers 'Replace saved password', ticked by default, with one hint line", async () => {
      await act(async () => {
        useAppStore.getState().requestPassword("example.com", "alice", "rejected", "password", {
          savedRejected: true,
        });
      });
      render();

      expect(query("password-prompt-save-label")?.textContent).toBe("Replace saved password");
      expect(query("password-prompt-save-checkbox")?.getAttribute("aria-checked")).toBe("true");
      const hint = query("password-prompt-save-hint");
      // The label already says a saved password exists (#10237): the hint
      // only says when it is replaced.
      expect(hint?.textContent).toBe("Replaced once this password connects.");
      // The hint describes the checkbox for assistive tech.
      expect(query("password-prompt-save-checkbox")?.getAttribute("aria-describedby")).toBe(
        hint?.id
      );
    });

    it("words the replace choice for a key passphrase", async () => {
      await act(async () => {
        useAppStore
          .getState()
          .requestPassword("example.com", "alice", "rejected", "key_passphrase", {
            savedRejected: true,
          });
      });
      render();

      expect(query("password-prompt-save-label")?.textContent).toBe("Replace saved passphrase");
      expect(query("password-prompt-save-hint")?.textContent).toBe(
        "Replaced once this passphrase connects."
      );
    });

    it("says 'kept' and 'enter the password' nowhere at rest (#10237)", async () => {
      await act(async () => {
        useAppStore
          .getState()
          .requestPassword(
            "build.example.com",
            "ci",
            savedSecretRejectedNotice("password"),
            "password",
            { savedRejected: true }
          );
      });
      render();

      // What is on screen: hidden nodes (Connect's at-rest reason) do not count.
      const shown = document.querySelector('[role="dialog"]')!.cloneNode(true) as HTMLElement;
      shown.querySelectorAll("[hidden]").forEach((el) => el.remove());
      const body = shown.textContent ?? "";
      expect(body).not.toMatch(/kept/i);
      expect(body).not.toMatch(/enter the password/i);
      // Why, for whom, and what the box does: each once.
      expect(body.match(/rejected/gi)).toHaveLength(1);
      expect(body.match(/Enter password for/g)).toHaveLength(1);
      expect(body.match(/Replaced once/g)).toHaveLength(1);
    });

    it("answers shouldSave=true when the user replaces the saved secret", async () => {
      let answer: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      await act(async () => {
        answer = useAppStore
          .getState()
          .requestPassword("example.com", "alice", "rejected", "password", { savedRejected: true });
      });
      render();
      typePassword("new-pw");
      act(() => query("password-prompt-connect")!.click());

      await expect(answer).resolves.toEqual({ password: "new-pw", shouldSave: true });
    });

    it("answers shouldSave=false when the user keeps the saved secret", async () => {
      let answer: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      await act(async () => {
        answer = useAppStore
          .getState()
          .requestPassword("example.com", "alice", "rejected", "password", { savedRejected: true });
      });
      render();
      typePassword("once-pw");
      act(() => query("password-prompt-save-checkbox")!.click());
      expect(query("password-prompt-save-checkbox")?.getAttribute("aria-checked")).toBe("false");
      act(() => query("password-prompt-connect")!.click());

      await expect(answer).resolves.toEqual({ password: "once-pw", shouldSave: false });
    });

    it("keeps the plain 'Save password' wording for a first-time prompt", async () => {
      await act(async () => {
        useAppStore.getState().requestPassword("example.com", "alice");
      });
      render();

      expect(query("password-prompt-save-label")?.textContent).toBe("Save password");
      expect(query("password-prompt-save-hint")?.textContent).toBe(
        "Saved once the connection succeeds."
      );
    });
  });

  it("keeps the typed password when the store turns active while the prompt is open (#4995)", async () => {
    let answer: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
    await act(async () => {
      answer = useAppStore.getState().requestPassword("example.com", "alice");
    });
    render();
    const input = query("password-prompt-input") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "typed-before-status");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "unlocked" },
      });
    });

    expect((query("password-prompt-input") as HTMLInputElement).value).toBe("typed-before-status");
    expect(query("password-prompt-save-checkbox")?.getAttribute("aria-checked")).toBe("true");
    act(() => {
      query("password-prompt-connect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await expect(answer).resolves.toEqual({ password: "typed-before-status", shouldSave: true });
  });

  describe("field-secret title (#5656)", () => {
    const title = () => document.querySelector(".ui-modal__title")?.textContent;

    it("titles a schema field secret after its field, never SSH", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("proxy.corp", "alice", "", "password", {
          label: "Desk",
          transport: "SSH",
          secretLabel: "Proxy password",
        });
      });
      render();

      expect(title()).toBe("Proxy password");
      expect(query("password-prompt-title")?.textContent).toBe("Proxy password");
      expect(labelOf(query("password-prompt-input"))).toBe("Proxy password");
      expect(title()).not.toContain("SSH");
    });

    it("titles an inline jump host's password as such", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("bastion", "ops", "", "password", {
          secretLabel: "Jump host password",
        });
      });
      render();

      expect(title()).toBe("Jump host password");
    });

    it("keeps the key passphrase title for a passphrase prompt", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("example.com", "alice", "", "key_passphrase", {
          secretLabel: "Proxy password",
        });
      });
      render();

      expect(title()).toBe("SSH key passphrase");
    });

    it("follows the secret label of the next queued prompt", async () => {
      let first: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      await act(async () => {
        first = useAppStore.getState().requestPassword("proxy.corp", "alice", "", "password", {
          secretLabel: "Proxy password",
        });
        void useAppStore.getState().requestPassword("example.com", "alice");
      });
      render();
      expect(title()).toBe("Proxy password");

      typeSecret("pw");
      act(() => {
        query("password-prompt-connect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await expect(first).resolves.toMatchObject({ password: "pw" });
      expect(title()).toBe("SSH password");
    });
  });

  describe("transport-aware title (#5617)", () => {
    const title = () => document.querySelector(".ui-modal__title")?.textContent;

    it("titles a telnet password after telnet, never SSH", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("10.0.0.7", "pi", "", "password", {
          label: "Lab switch",
          transport: "Telnet",
        });
      });
      render();

      expect(title()).toBe("Telnet password");
      expect(title()).not.toContain("SSH");
      // The product run reads the title by this hook.
      expect(query("password-prompt-title")?.textContent).toBe("Telnet password");
      expect(labelOf(query("password-prompt-input"))).toBe("Telnet password");
      expect(document.body.textContent).not.toContain("SSH");
    });

    it("titles a remote-desktop password after its transport", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("office", "me", "", "password", { transport: "VNC" });
      });
      render();

      expect(title()).toBe("VNC password");
    });

    it("keeps the SSH title when no transport is given", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("example.com", "alice");
      });
      render();

      expect(title()).toBe("SSH password");
      expect(query("password-prompt-connection")).toBeNull();
    });

    it("uses sentence case for the key passphrase title", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("example.com", "alice", "", "key_passphrase", {
          label: "sys-pr-cred-master-209368c7",
        });
      });
      render();

      // No connection name in the title, so a long name never wraps it.
      expect(title()).toBe("SSH key passphrase");
      expect(query("password-prompt-connection")?.textContent).toBe(
        "Connection: sys-pr-cred-master-209368c7"
      );
    });

    it("names the key file a passphrase unlocks", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("127.0.0.1", "arne", "", "key_passphrase", {
          keyPath: "~/.ssh/id_ed25519",
        });
      });
      render();

      expect(query("password-prompt-description")?.textContent).toBe(
        "Enter the passphrase for key id_ed25519, used by arne@127.0.0.1"
      );
    });

    it("names a long key by its file name, with the full path in a tooltip (#5838)", async () => {
      const keyPath = "/Users/someone/work/projects/deploy/keys/prod-db-ed25519";
      await act(async () => {
        void useAppStore.getState().requestPassword("db.example", "ops", "", "key_passphrase", {
          keyPath,
        });
      });
      render();

      const description = query("password-prompt-description")!;
      expect(description.textContent).toBe(
        "Enter the passphrase for key prod-db-ed25519, used by ops@db.example"
      );
      expect(description.textContent).not.toContain("/Users/");
      // The full path is in the shared tooltip on the key name (#9896).
      expect(description.hasAttribute("title")).toBe(false);
      expect(tooltipOf(query("password-prompt-key"))).toBe(keyPath);
    });

    it("names a Windows key path by its file name too", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("h", "u", "", "key_passphrase", {
          keyPath: "C:\\Users\\me\\.ssh\\id_rsa",
        });
      });
      render();
      expect(query("password-prompt-description")?.textContent).toBe(
        "Enter the passphrase for key id_rsa, used by u@h"
      );
    });

    it("ignores a key path on a password prompt", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("example.com", "alice", "", "password", {
          keyPath: "~/.ssh/id_ed25519",
        });
      });
      render();

      expect(query("password-prompt-description")?.textContent).toBe(
        "Enter password for alice@example.com"
      );
    });

    it("follows the transport of the next queued prompt", async () => {
      let first: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      await act(async () => {
        first = useAppStore
          .getState()
          .requestPassword("a.example", "alice", "", "password", { transport: "Telnet" });
        void useAppStore.getState().requestPassword("b.example", "bob");
      });
      render();
      expect(title()).toBe("Telnet password");

      typeSecret("pw");
      act(() => {
        query("password-prompt-connect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await expect(first).resolves.toMatchObject({ password: "pw" });
      expect(title()).toBe("SSH password");
    });
  });

  describe("unencrypted telnet password (#5749)", () => {
    const line = () => query("password-prompt-unencrypted");

    it("says a telnet password travels unencrypted", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("10.0.0.7", "pi", "", "password", { transport: "Telnet" });
      });
      render();

      expect(line()?.textContent).toBe("Telnet sends this password unencrypted.");
      // The shared warning Callout (#9718): primary text on its tint (#5740).
      expect(line()?.getAttribute("data-tone")).toBe("warning");
    });

    it("says termiHub answers the telnet login prompt (#5838)", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("10.0.0.7", "pi", "", "password", { transport: "Telnet" });
      });
      render();

      expect(query("password-prompt-description")?.textContent).toBe(
        "Enter the password for pi@10.0.0.7. termiHub answers the server's login prompt for you."
      );
    });

    it("keeps the plain description for an SSH password", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("example.com", "alice", "", "password", { transport: "SSH" });
      });
      render();

      expect(query("password-prompt-description")?.textContent).not.toContain("login prompt");
    });

    it("shows no unencrypted line for an SSH password", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("example.com", "alice", "", "password", { transport: "SSH" });
      });
      render();

      expect(line()).toBeNull();
    });

    it("shows no unencrypted line when no transport is given", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("example.com", "alice");
      });
      render();

      expect(line()).toBeNull();
    });

    it("does not flag a schema field secret on a telnet connection", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("10.0.0.7", "pi", "", "password", {
          transport: "Telnet",
          secretLabel: "Proxy password",
        });
      });
      render();

      expect(line()).toBeNull();
    });
  });

  describe("concurrent prompts (#4312)", () => {
    function typePassword(value: string) {
      const input = query("password-prompt-input") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    function clickConnect() {
      act(() => {
        query("password-prompt-connect")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    }

    it("names the connection the prompt is for on its own line (#5617)", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("db.example", "alice", "", "password", { label: "Prod DB" });
      });
      render();

      // The title stays short; the name sits on a truncating line of its own.
      expect(document.querySelector(".ui-modal__title")?.textContent).toBe("SSH password");
      const line = query("password-prompt-connection");
      expect(line?.textContent).toBe("Connection: Prod DB");
      // Cut, the name shows in the shared tooltip, never a native title (#9896).
      expect(line?.querySelector("[title]")).toBeNull();
      expect(line?.hasAttribute("title")).toBe(false);
      expect(line?.classList.contains("password-prompt__connection")).toBe(true);
    });

    it("says how many more prompts are waiting, and none for a single prompt", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("a.example", "alice");
      });
      render();
      expect(query("password-prompt-queue")).toBeNull();

      await act(async () => {
        void useAppStore.getState().requestPassword("b.example", "bob");
        void useAppStore.getState().requestPassword("c.example", "carol");
      });
      expect(query("password-prompt-queue")?.textContent).toBe("2 more password prompts waiting");
    });

    it("names waiting passphrase prompts by their own word (#8469)", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("a.example", "alice");
        void useAppStore.getState().requestPassword("b.example", "bob", "", "key_passphrase");
      });
      render();
      expect(query("password-prompt-queue")?.textContent).toBe("1 more passphrase prompt waiting");
    });

    it("says just prompts when passwords and passphrases wait together (#8469)", async () => {
      await act(async () => {
        void useAppStore.getState().requestPassword("a.example", "alice");
        void useAppStore.getState().requestPassword("b.example", "bob", "", "key_passphrase");
        void useAppStore.getState().requestPassword("c.example", "carol");
      });
      render();
      expect(query("password-prompt-queue")?.textContent).toBe("2 more prompts waiting");
    });

    it("keeps the user@host on one line, never broken at its hyphen (#8469)", async () => {
      await act(async () => {
        void useAppStore
          .getState()
          .requestPassword("prod-db.example.com", "deploy", "", "key_passphrase", {
            keyPath: "/home/deploy/.ssh/id_ed25519",
          });
      });
      render();
      const target = query("password-prompt-target");
      expect(target?.textContent).toBe("deploy@prod-db.example.com");
      expect(target?.classList.contains("ui-token-host")).toBe(true);
      expect(query("password-prompt-description")?.textContent).toBe(
        "Enter the passphrase for key id_ed25519, used by deploy@prod-db.example.com"
      );
    });

    it("answers the first prompt, then shows the next with a fresh input", async () => {
      let first: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      let second: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      await act(async () => {
        first = useAppStore.getState().requestPassword("a.example", "alice");
        second = useAppStore
          .getState()
          .requestPassword("b.example", "bob", "", "password", { label: "Jump host" });
      });
      render();

      typePassword("pw-a");
      clickConnect();
      await expect(first).resolves.toMatchObject({ password: "pw-a" });

      expect(query("password-prompt-description")?.textContent).toContain("bob@b.example");
      expect(query("password-prompt-connection")?.textContent).toBe("Connection: Jump host");
      expect((query("password-prompt-input") as HTMLInputElement).value).toBe("");
      expect(query("password-prompt-queue")).toBeNull();

      typePassword("pw-b");
      clickConnect();
      await expect(second).resolves.toMatchObject({ password: "pw-b" });
      expect(query("password-prompt-input")).toBeNull();
    });

    it("cancel dismisses only the prompt on screen", async () => {
      let first: Promise<PasswordPromptAnswer | null> = Promise.resolve(null);
      await act(async () => {
        first = useAppStore.getState().requestPassword("a.example", "alice");
        void useAppStore.getState().requestPassword("b.example", "bob");
      });
      render();

      act(() => {
        query("password-prompt-cancel")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await expect(first).resolves.toBeNull();
      expect(query("password-prompt-description")?.textContent).toContain("bob@b.example");
    });
  });
});
