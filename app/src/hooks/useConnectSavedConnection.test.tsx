/**
 * Regression tests for {@link useConnectSavedConnection}.
 *
 * This hook is the extracted saved-connection connect flow that previously
 * lived inline in `ConnectionList` (#1484). These tests pin the credential
 * behavior — password/passphrase prompting (#885), inline-password shortcut
 * (#963), keeping a rejected credential (#5156), and save-after-connect opt-in — so the extraction and
 * any future refactor stay behavior-identical to the sidebar's connect path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useConnectSavedConnection } from "./useConnectSavedConnection";
import type { SavedConnection, ConnectionTypeInfo } from "@/types/connection";
import {
  resolveCredential,
  createTerminal,
  storeCredential,
  isSshKeyEncrypted,
} from "@/services/api";
import { frontendError } from "@/utils/frontendLog";
import { toast } from "@/components/ui";
import { backendPlugin } from "@/test/pluginFixtures";
import {
  authFailed,
  connected,
  connecting,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { __trustAllSavedConnectionsForTest } from "@/services/savedConnectionTrust";

// The connect flow under test, not the check of changed connections (#6065).
__trustAllSavedConnectionsForTest(true);

const sessionRegion = installSessionLifecycleHarness();

vi.mock("@/services/api", () => ({
  createTerminal: vi.fn(() => Promise.resolve("session-1")),
  storeCredential: vi.fn(() => Promise.resolve()),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  // Default: key files are encrypted. Tests override per-case.
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
}));

const mockedResolveCredential = vi.mocked(resolveCredential);
const mockedCreateTerminal = vi.mocked(createTerminal);
const mockedStoreCredential = vi.mocked(storeCredential);
const mockedIsSshKeyEncrypted = vi.mocked(isSshKeyEncrypted);

/** A saved SSH connection; "Save credentials" defaults to on (#6963). */
function makeSshConn(id: string, authMethod: string, savePassword = true): SavedConnection {
  return {
    id,
    name: `SSH ${id}`,
    folderId: null,
    config: {
      type: "ssh",
      config: {
        host: "host.example.com",
        username: "user",
        authMethod,
        savePassword,
      },
    },
  };
}

/** A minimal registry entry; `terminal` omitted means terminal-capable. */
function connType(typeId: string, terminal?: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId.toUpperCase(),
    icon: "",
    schema: { groups: [] },
    capabilities: {
      monitoring: false,
      fileBrowser: true,
      resize: false,
      persistent: false,
      ...(terminal !== undefined ? { terminal } : {}),
    },
  };
}

/** An FTP saved connection with a host but no credential-triggering authMethod. */
function makeFtpConn(id: string): SavedConnection {
  return {
    id,
    name: `FTP ${id}`,
    folderId: null,
    config: { type: "ftp", config: { host: "ftp.example.com", port: 21 } },
  };
}

let container: HTMLDivElement;
let root: Root;
let addTabSpy: ReturnType<typeof vi.fn>;
let loadingToastSpy: ReturnType<typeof vi.spyOn>;
let dismissToastSpy: ReturnType<typeof vi.spyOn>;
let infoToastSpy: ReturnType<typeof vi.spyOn>;

async function renderHook(): Promise<ReturnType<typeof useConnectSavedConnection>> {
  let api: ReturnType<typeof useConnectSavedConnection> | undefined;
  function Harness() {
    api = useConnectSavedConnection();
    return null;
  }
  await act(async () => {
    root.render(React.createElement(Harness));
  });
  return api!;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  mockedResolveCredential.mockResolvedValue(null);
  mockedCreateTerminal.mockResolvedValue("session-1");
  mockedIsSshKeyEncrypted.mockResolvedValue(true);
  addTabSpy = vi.fn(() => "tab-1");
  // Toast is the connect feedback surface. Stub the helpers so the
  // hook's connecting-indicator lifecycle and cancel acknowledgement are
  // observable without a mounted ToastProvider.
  loadingToastSpy = vi.spyOn(toast, "loading").mockReturnValue("connecting-toast");
  dismissToastSpy = vi.spyOn(toast, "dismiss").mockImplementation(() => {});
  infoToastSpy = vi.spyOn(toast, "info").mockReturnValue("info-toast");
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    addTab: addTabSpy as unknown as ReturnType<typeof useAppStore.getState>["addTab"],
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

describe("useConnectSavedConnection", () => {
  it("prompts for password auth when no credential is stored", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-no-cred", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    expect(addTabSpy).not.toHaveBeenCalled();
  });

  it("says in the prompt why a saved password could not be read (#6964)", async () => {
    mockedResolveCredential.mockRejectedValue({
      kind: "accessDenied",
      store: "os_keychain",
      reason: "PlatformFailure, OSStatus -25293 errSecAuthFailed",
      message: "Failed to read OS keychain entry for pw-denied:password: …",
    });
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-denied", "password"));
      for (let i = 0; i < 4; i++) await Promise.resolve();
    });
    const state = useAppStore.getState();
    expect(state.passwordPromptOpen).toBe(true);
    expect(state.passwordPromptNotice).toBe(
      "termiHub couldn't read the saved password from the Secret Service keyring: access was denied. Allow access when the system asks, or enter the password to connect — ticking Save replaces the saved item."
    );
    // The raw reason sits behind the prompt's Details, not in the sentence (#7183).
    expect(state.passwordPromptNoticeDetails).toBe(
      "PlatformFailure, OSStatus -25293 errSecAuthFailed"
    );
    expect(addTabSpy).not.toHaveBeenCalled();
  });

  it("prompts without a notice when nothing is saved", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-none", "password"));
      for (let i = 0; i < 4; i++) await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptNotice).toBe("");
  });

  it("queues two concurrent connects' prompts and opens both tabs (#4312)", async () => {
    const { connect } = await renderHook();
    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = connect(makeSshConn("pw-a", "password"));
      second = connect(makeSshConn("pw-b", "password"));
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    // Both prompts are pending; the first is shown, titled with its connection.
    expect(useAppStore.getState().passwordPromptQueue).toHaveLength(2);
    expect(useAppStore.getState().passwordPromptLabel).toBe("SSH pw-a");

    await act(async () => {
      useAppStore.getState().submitPassword("pw-1");
      await first;
    });
    expect(useAppStore.getState().passwordPromptLabel).toBe("SSH pw-b");
    await act(async () => {
      useAppStore.getState().submitPassword("pw-2");
      await second;
    });

    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(addTabSpy).toHaveBeenCalledTimes(2);
    expect(addTabSpy.mock.calls.map((c) => c[0])).toEqual(["SSH pw-a", "SSH pw-b"]);
  });

  describe("the Save box decides whether a stored secret is used (#6963)", () => {
    const cases = [
      { auth: "password", save: true, reads: true },
      { auth: "password", save: false, reads: false },
      { auth: "key", save: true, reads: true },
      { auth: "key", save: false, reads: false },
    ] as const;
    it.each(cases)(
      "$auth auth, Save $save → stored secret used: $reads",
      async ({ auth, save, reads }) => {
        mockedResolveCredential.mockResolvedValue("stored-secret");
        const { connect } = await renderHook();
        await act(async () => {
          void connect(makeSshConn(`${auth}-${save}`, auth, save));
          for (let i = 0; i < 8; i++) await Promise.resolve();
        });
        const state = useAppStore.getState();
        if (reads) {
          expect(mockedResolveCredential).toHaveBeenCalled();
          expect(state.passwordPromptOpen).toBe(false);
        } else {
          // Not even looked up: the prompt asks, its Save box unticked.
          expect(mockedResolveCredential).not.toHaveBeenCalled();
          expect(state.passwordPromptOpen).toBe(true);
          expect(state.passwordPromptSaveDefault).toBe(false);
        }
      }
    );

    it.each(["password", "key"] as const)(
      "%s auth with Save on and nothing stored prompts with the box ticked",
      async (auth) => {
        const { connect } = await renderHook();
        await act(async () => {
          void connect(makeSshConn(`${auth}-empty`, auth, true));
          for (let i = 0; i < 8; i++) await Promise.resolve();
        });
        expect(useAppStore.getState().passwordPromptOpen).toBe(true);
        expect(useAppStore.getState().passwordPromptSaveDefault).toBe(true);
      }
    );
  });

  it("does not prompt for password auth when a stored credential exists", async () => {
    mockedResolveCredential.mockResolvedValue("stored-secret");
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeSshConn("pw-with-cred", "password"));
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(mockedCreateTerminal).toHaveBeenCalledOnce();
    // Opened against the pre-validated session id.
    expect(addTabSpy).toHaveBeenCalledWith(
      "SSH pw-with-cred",
      "ssh",
      expect.anything(),
      expect.objectContaining({ sessionId: "session-1" })
    );
  });

  it("prompts for an encrypted key when no passphrase is stored", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("key-no-pass", "key", true));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
  });

  it("prompts for an encrypted key even when savePassword is off (#885)", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("key-enc-no-save", "key", false));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
  });

  it("does not prompt for an unencrypted key even with savePassword on (#885)", async () => {
    mockedIsSshKeyEncrypted.mockResolvedValue(false);
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeSshConn("key-unencrypted", "key", true));
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  it("uses an inline password directly without consulting the store (#963)", async () => {
    const conn = makeSshConn("pw-inline", "password");
    (conn.config.config as Record<string, unknown>).password = "inline-secret";
    const { connect } = await renderHook();
    await act(async () => {
      await connect(conn);
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(mockedResolveCredential).not.toHaveBeenCalled();
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  it("does not prompt for agent auth", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeSshConn("agent-auth", "agent"));
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  it("opens a local (non-SSH) connection directly", async () => {
    const conn: SavedConnection = {
      id: "local-conn",
      name: "Local Shell",
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
    };
    const { connect } = await renderHook();
    await act(async () => {
      await connect(conn);
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  // #5156: a rejected saved secret is KEPT — never deleted before the user
  // decides — and the re-prompt offers to replace it.
  it("keeps a rejected stored credential and re-prompts with the replace choice (#5156)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-secret");
    // The backend marks a genuine auth rejection with the typed, locale-
    // independent code.
    mockedCreateTerminal.mockRejectedValue(
      new Error("[thub-code:auth_failed] Authentication failed")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-rejected", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    expect(useAppStore.getState().passwordPromptSavedRejected).toBe(true);
    expect(mockedStoreCredential).not.toHaveBeenCalled();
  });

  it("reconnects with the same kept secret after a transient rejection (#5156)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-secret");
    mockedCreateTerminal
      .mockRejectedValueOnce(new Error("[thub-code:auth_failed] Authentication failed"))
      .mockResolvedValueOnce("session-2");
    const { connect } = await renderHook();
    const conn = makeSshConn("pw-transient", "password");
    let first: Promise<unknown> | undefined;
    await act(async () => {
      first = connect(conn);
      await Promise.resolve();
      await Promise.resolve();
    });
    // The user dismisses the re-prompt: nothing is changed in the store.
    await act(async () => {
      useAppStore.getState().dismissPasswordPrompt();
      await first;
    });
    expect(addTabSpy).not.toHaveBeenCalled();

    // The next connect reads the same saved secret — still there — and succeeds.
    await act(async () => {
      await connect(conn);
    });
    expect(mockedCreateTerminal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ password: "saved-secret" }),
      }),
      // The pre-connect runs under its own abortable connect id (#5180).
      expect.stringMatching(/^preconnect-/),
      undefined,
      undefined,
      undefined,
      "pw-transient"
    );
    expect(addTabSpy).toHaveBeenCalledWith(
      "SSH pw-transient",
      "ssh",
      expect.anything(),
      expect.objectContaining({ sessionId: "session-2" })
    );
    expect(mockedStoreCredential).not.toHaveBeenCalled();
  });

  it("resolves the external connection's own scoped credential (#3591)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-secret");
    const { connect } = await renderHook();
    const conn = { ...makeSshConn("x", "password"), sourceFile: "/team.json" };
    await act(async () => {
      await connect(conn);
    });
    expect(mockedResolveCredential).toHaveBeenCalledWith("x", "password", "/team.json");
  });

  it("replaces a rejected secret only once the new one connects (#5156, #3591)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-secret");
    mockedCreateTerminal.mockRejectedValue(
      new Error("[thub-code:auth_failed] Authentication failed")
    );
    const { connect } = await renderHook();
    const conn = { ...makeSshConn("x", "password"), sourceFile: "/team.json" };
    await act(async () => {
      void connect(conn);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      useAppStore.getState().submitPassword("new-secret", true);
      await Promise.resolve();
    });
    await flushSessionRegion();
    expect(addTabSpy).toHaveBeenCalledOnce();
    // The tab is connecting: the saved secret is not replaced yet.
    sessionRegion.transport.setSession("tab-1", connecting());
    await flushSessionRegion();
    expect(mockedStoreCredential).not.toHaveBeenCalled();

    sessionRegion.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    expect(mockedStoreCredential).toHaveBeenCalledWith("x", "password", "new-secret", "/team.json");
  });

  it("keeps the saved secret when the replace box is unticked (#5156)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-secret");
    mockedCreateTerminal.mockRejectedValue(
      new Error("[thub-code:auth_failed] Authentication failed")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-keep", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      useAppStore.getState().submitPassword("once-secret", false);
      await Promise.resolve();
    });
    sessionRegion.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    // The typed secret is used for this connect only.
    expect(addTabSpy).toHaveBeenCalledWith(
      "SSH pw-keep",
      "ssh",
      expect.objectContaining({
        config: expect.objectContaining({ password: "once-secret" }),
      }),
      expect.anything()
    );
    expect(mockedStoreCredential).not.toHaveBeenCalled();
  });

  it("shows a save that fails after connecting, with why (#6964)", async () => {
    const { toast } = await import("@/components/ui");
    const failure = vi.spyOn(toast, "failure").mockReturnValue("err");
    mockedStoreCredential.mockRejectedValueOnce(new Error("keychain locked"));
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-savefail", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      useAppStore.getState().submitPassword("typed", true);
      await Promise.resolve();
    });
    sessionRegion.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    await flushSessionRegion();
    expect(vi.mocked(frontendError)).toHaveBeenCalledWith(
      "connection_list",
      expect.stringContaining("Failed to save the password for")
    );
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/^Couldn't save the password for “/),
        reason: new Error("keychain locked"),
        action: expect.objectContaining({ label: "Open Passwords settings" }),
      })
    );
    failure.mockRestore();
  });

  it("keeps a stored credential on a non-English auth failure (typed signal)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-secret");
    // A localized/reworded remote message that no English substring test would
    // match — the typed code still drives the rejection handling.
    mockedCreateTerminal.mockRejectedValue(
      new Error("[thub-code:auth_failed] Authentifizierung fehlgeschlagen")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-i18n", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    expect(useAppStore.getState().passwordPromptSavedRejected).toBe(true);
  });

  it("never discards a valid credential for a non-auth error mentioning 'auth failed'", async () => {
    mockedResolveCredential.mockResolvedValue("good-secret");
    // A transport error whose text happens to contain "auth failed" but carries
    // NO typed code — it must not delete the credential (the inverse
    // mis-fire). A substring gate, which discards on the text alone, fails
    // this.
    mockedCreateTerminal.mockRejectedValue(
      new Error("SSH error: ssh-agent auth failed: broken pipe")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-transport", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockedStoreCredential).not.toHaveBeenCalled();
    // Non-auth failure: the tab is opened to surface the error, no re-prompt.
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  it("keeps the saved password when only the typed one-time code is rejected (#3376)", async () => {
    mockedResolveCredential.mockResolvedValue("good-secret");
    const errorToastSpy = vi.spyOn(toast, "error").mockReturnValue("error-toast");
    mockedCreateTerminal.mockRejectedValue({
      code: "second_factor_failed",
      message: "Verification code rejected — try again",
      details: null,
    });
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeSshConn("pw-otp", "password"));
    });
    // The saved password was accepted — never discarded, never re-prompted.
    expect(mockedStoreCredential).not.toHaveBeenCalled();
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(errorToastSpy).toHaveBeenCalledWith("Verification code rejected", {
      description: "Try again with a new code.",
    });
    // The tab retries WITH the saved password, so only a fresh code is asked.
    expect(addTabSpy).toHaveBeenCalledWith(
      "SSH pw-otp",
      "ssh",
      expect.objectContaining({
        config: expect.objectContaining({ password: "good-secret" }),
      }),
      expect.anything()
    );
  });

  it("opens a terminal-less type (FTP) into a browser-only file-browser tab (#1335)", async () => {
    useAppStore.setState({ connectionTypes: [connType("ftp", false), connType("ssh")] });
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeFtpConn("browse"));
    });
    expect(addTabSpy).toHaveBeenCalledWith(
      "FTP browse",
      "ftp",
      expect.anything(),
      expect.objectContaining({ contentType: "file-browser" })
    );
    // A terminal-less connection must not mint a session up front here; the
    // file-browser tab creates it via its own path once mounted.
    expect(mockedCreateTerminal).not.toHaveBeenCalled();
  });

  it("opens a terminal-capable type into a normal terminal tab (no file-browser content type)", async () => {
    useAppStore.setState({ connectionTypes: [connType("ftp", false), connType("ssh")] });
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeSshConn("agent-auth", "agent"));
    });
    expect(addTabSpy).toHaveBeenCalledWith(
      "SSH agent-auth",
      "ssh",
      expect.anything(),
      expect.objectContaining({ contentType: undefined })
    );
  });

  it("stores the passphrase as key_passphrase only once the connect succeeds (#5156)", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("key-store", "key", true));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      useAppStore.getState().submitPassword("my-passphrase", true);
      await Promise.resolve();
    });
    // Typed but not yet proven: nothing is saved before the session is up.
    expect(mockedStoreCredential).not.toHaveBeenCalled();
    sessionRegion.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    expect(mockedStoreCredential).toHaveBeenCalledWith(
      "key-store",
      "key_passphrase",
      "my-passphrase",
      undefined
    );
  });

  it("never saves a typed password the server rejects (a typo, #5156)", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-typo", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      useAppStore.getState().submitPassword("typo", true);
      await Promise.resolve();
    });
    sessionRegion.transport.setSession("tab-1", connecting());
    await flushSessionRegion();
    sessionRegion.transport.setSession("tab-1", authFailed());
    await flushSessionRegion();
    // A later success of a different attempt cannot resurrect the typo.
    sessionRegion.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    expect(mockedStoreCredential).not.toHaveBeenCalled();
  });

  // The pre-connect window (unlock → resolve → blocking pre-connect
  // handshake) must not be a silent gap — a connecting indicator appears up
  // front and is dismissed when the tab/overlay takes over or the prompt shows.
  it("shows a connecting indicator during the slow pre-connect and dismisses it when the tab opens", async () => {
    mockedResolveCredential.mockResolvedValue("stored-secret");
    const { connect } = await renderHook();
    await act(async () => {
      await connect(makeSshConn("pw-slow", "password"));
    });
    expect(loadingToastSpy).toHaveBeenCalledWith(
      "Connecting…",
      expect.objectContaining({ action: expect.objectContaining({ label: "Abort" }) })
    );
    // The opened tab (and its own connection overlay) takes over feedback, so
    // the pre-connect indicator is cleared.
    expect(dismissToastSpy).toHaveBeenCalledWith("connecting-toast");
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  it("dismisses the connecting indicator before showing the password prompt", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-prompt", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadingToastSpy).toHaveBeenCalledWith(
      "Connecting…",
      expect.objectContaining({ action: expect.objectContaining({ label: "Abort" }) })
    );
    // The prompt modal is now the feedback surface — the toast is dismissed
    // rather than left lingering behind the dialog.
    expect(dismissToastSpy).toHaveBeenCalledWith("connecting-toast");
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
  });

  // Cancelling the prompt must acknowledge the click (matching the
  // editor path's toast.info) instead of returning silently.
  it("toasts an acknowledgement when the password prompt is cancelled", async () => {
    const { connect } = await renderHook();
    let connectPromise: Promise<unknown> | undefined;
    await act(async () => {
      connectPromise = connect(makeSshConn("pw-cancel", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    await act(async () => {
      useAppStore.getState().dismissPasswordPrompt();
      await connectPromise;
    });
    // #5838: it names the connection and offers to try again.
    expect(infoToastSpy).toHaveBeenCalledWith(
      expect.stringMatching(/^Connect to “.+” canceled\.$/),
      expect.objectContaining({ action: expect.objectContaining({ label: "Retry" }) })
    );
    expect(addTabSpy).not.toHaveBeenCalled();
  });

  // A rejected stored credential is kept (#5156) and the re-prompt
  // carries an explanatory notice — surfaced IN the prompt, not as a separate
  // error toast. The rejection gates on the typed auth-failure code.
  it("re-prompts with an explanatory notice when a stored credential is rejected", async () => {
    mockedResolveCredential.mockResolvedValue("stale-secret");
    mockedCreateTerminal.mockRejectedValue(
      new Error("[thub-code:auth_failed] Authentication failed")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-reprompt", "password"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    expect(useAppStore.getState().passwordPromptNotice).toBe(
      "The saved password was rejected. It is kept — enter the password to connect."
    );
    // No separate mid-connect error toast — the reason rides inside the prompt.
    expect(infoToastSpy).not.toHaveBeenCalled();
  });

  // #5184: the backend now types a key that will not decrypt with the saved
  // passphrase as `auth_failed`, so the passphrase re-entry flow fires: the
  // saved passphrase is kept, the prompt asks for a passphrase and offers to
  // replace it, and a replacement is stored only once it connects (#5156).
  it("re-prompts for the passphrase when the saved one fails to decrypt the key (#5184)", async () => {
    mockedResolveCredential.mockResolvedValue("old-passphrase");
    mockedCreateTerminal.mockRejectedValue(
      new Error("[thub-code:auth_failed] Authentication failed")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("key-rejected", "key", true));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const state = useAppStore.getState();
    expect(state.passwordPromptOpen).toBe(true);
    expect(state.passwordPromptKind).toBe("key_passphrase");
    expect(state.passwordPromptSavedRejected).toBe(true);
    expect(state.passwordPromptNotice).toBe(
      "The saved passphrase was rejected. It is kept — enter the passphrase to connect."
    );
    expect(mockedStoreCredential).not.toHaveBeenCalled();

    await act(async () => {
      useAppStore.getState().submitPassword("new-passphrase", true);
      await Promise.resolve();
    });
    await flushSessionRegion();
    expect(addTabSpy).toHaveBeenCalledWith(
      "SSH key-rejected",
      "ssh",
      expect.objectContaining({
        config: expect.objectContaining({ password: "new-passphrase" }),
      }),
      expect.anything()
    );
    expect(mockedStoreCredential).not.toHaveBeenCalled();
    sessionRegion.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    expect(mockedStoreCredential).toHaveBeenCalledWith(
      "key-rejected",
      "key_passphrase",
      "new-passphrase",
      undefined
    );
  });

  // #8841: the backend names a passphrase that does not unlock the key, so the
  // re-prompt says so instead of blaming the server.
  it("re-prompts for the passphrase when it does not unlock the key (#8841)", async () => {
    mockedResolveCredential.mockResolvedValue("old-passphrase");
    mockedCreateTerminal.mockRejectedValue({
      code: "auth_failed",
      message: "Authentication failed: the passphrase does not unlock the private key",
      details: { authFailure: { reason: "passphraseWrong", acceptedMethods: [] } },
    });
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("key-wrong-pass", "key", true));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const state = useAppStore.getState();
    expect(state.passwordPromptOpen).toBe(true);
    expect(state.passwordPromptKind).toBe("key_passphrase");
    expect(state.passwordPromptSavedRejected).toBe(true);
    expect(state.passwordPromptNotice).toBe(
      "The saved passphrase doesn't unlock the key. It is kept — enter the passphrase to connect."
    );
    expect(addTabSpy).not.toHaveBeenCalled();
  });

  // #8841: the passphrase was right and the server refused the key. Asking
  // for the passphrase again could never help, so no prompt opens: the tab
  // opens on the failure, whose screen offers Edit connection.
  it("never re-prompts for the passphrase when the server refused the key (#8841)", async () => {
    mockedResolveCredential.mockResolvedValue("right-passphrase");
    mockedCreateTerminal.mockRejectedValue({
      code: "auth_failed",
      message: "Authentication failed: the server did not accept the key. It accepts: publickey",
      details: { authFailure: { reason: "keyRefused", acceptedMethods: ["publickey"] } },
    });
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("key-refused", "key", true));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const state = useAppStore.getState();
    expect(state.passwordPromptOpen).toBe(false);
    expect(state.passwordPromptNotice).toBe("");
    expect(addTabSpy).toHaveBeenCalledOnce();
    expect(mockedStoreCredential).not.toHaveBeenCalled();
  });

  // #8842: a password connection to a server that accepts public keys only.
  // No password can work, so it is not asked for again.
  it("never re-prompts when the server does not accept the sign-in method (#8842)", async () => {
    mockedResolveCredential.mockResolvedValue("saved-password");
    mockedCreateTerminal.mockRejectedValue({
      code: "auth_failed",
      message:
        "Authentication failed: the server does not accept this sign-in method. It accepts: publickey",
      details: { authFailure: { reason: "methodNotOffered", acceptedMethods: ["publickey"] } },
    });
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-not-offered", "password"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const state = useAppStore.getState();
    expect(state.passwordPromptOpen).toBe(false);
    expect(state.passwordPromptSavedRejected).toBe(false);
    expect(addTabSpy).toHaveBeenCalledOnce();
    expect(mockedStoreCredential).not.toHaveBeenCalled();
  });

  it("shows no re-prompt notice for an ordinary first-time password prompt", async () => {
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-first", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    expect(useAppStore.getState().passwordPromptNotice).toBe("");
  });

  it("adds no rejection notice on a non-auth error mentioning 'auth failed' (typed gating)", async () => {
    mockedResolveCredential.mockResolvedValue("good-secret");
    // Transport error whose text contains "auth failed" but carries NO typed
    // code: the credential must survive and no notice must be raised.
    mockedCreateTerminal.mockRejectedValue(
      new Error("SSH error: ssh-agent auth failed: broken pipe")
    );
    const { connect } = await renderHook();
    await act(async () => {
      void connect(makeSshConn("pw-transport-notice", "password"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockedStoreCredential).not.toHaveBeenCalled();
    expect(useAppStore.getState().passwordPromptNotice).toBe("");
    // Non-auth failure opens the tab to surface the error; no re-prompt.
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    expect(addTabSpy).toHaveBeenCalledOnce();
  });

  describe("missing plugin (#3344)", () => {
    const pluginConn: SavedConnection = {
      id: "kube",
      name: "Kube",
      folderId: null,
      config: { type: "plugin:acme:k8s", config: {} },
    };

    it("refuses to connect with a clear message when the plugin is disabled", async () => {
      const errorSpy = vi.spyOn(toast, "error").mockReturnValue("err");
      useAppStore.setState({
        plugins: [backendPlugin("acme", "k8s", "disabled", "Acme")],
        pluginsLoaded: true,
      });
      const { connect } = await renderHook();
      await act(async () => {
        await connect(pluginConn);
      });
      expect(errorSpy).toHaveBeenCalledWith(
        "Couldn't connect to “Kube”",
        expect.objectContaining({ description: "Plugin “Acme” is disabled" })
      );
      expect(addTabSpy).not.toHaveBeenCalled();
    });

    it("connects when the plugin is active", async () => {
      useAppStore.setState({ plugins: [backendPlugin("acme", "k8s")], pluginsLoaded: true });
      const { connect } = await renderHook();
      await act(async () => {
        await connect(pluginConn);
      });
      expect(addTabSpy).toHaveBeenCalledOnce();
    });

    it("does not block before the plugin list has loaded", async () => {
      useAppStore.setState({ plugins: [], pluginsLoaded: false });
      const { connect } = await renderHook();
      await act(async () => {
        await connect(pluginConn);
      });
      expect(addTabSpy).toHaveBeenCalledOnce();
    });
  });
});
