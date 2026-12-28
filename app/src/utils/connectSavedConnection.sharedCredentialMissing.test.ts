/**
 * A connection whose shared credential gives no secret (#9754) — deleted,
 * of the other kind, or with nothing saved — opens the password prompt with
 * the cause in its notice and the one-click fix as the notice's action,
 * never a bare prompt. Driven through the real password-prompt slice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/services/api", () => ({
  createTerminal: vi.fn(() => Promise.resolve("session-1")),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  closeTerminal: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/services/namedCredentials", () => ({
  resolveNamedCredential: vi.fn(),
}));

vi.mock("@/services/events", () => ({
  onConnectProgress: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));

import { toast } from "@/components/ui";
import { resolveNamedCredential } from "@/services/namedCredentials";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import type { NamedCredentialMissing } from "@/types/generated/NamedCredentialMissing";
import { connectSavedConnection } from "./connectSavedConnection";
import { __trustAllSavedConnectionsForTest } from "@/services/savedConnectionTrust";

// The connect flow under test, not the check of changed connections (#6065).
__trustAllSavedConnectionsForTest(true);

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function sharedPassword(): SavedConnection {
  return {
    id: "conn-1",
    name: "web-1",
    folderId: null,
    config: {
      type: "ssh",
      config: {
        host: "db.example",
        username: "ops",
        authMethod: "password",
        credentialRef: "nc-ops",
      },
    },
  };
}

function sharedKey(): SavedConnection {
  return {
    id: "conn-2",
    name: "build-1",
    folderId: null,
    config: {
      type: "ssh",
      config: {
        host: "build.example",
        username: "ci",
        authMethod: "key",
        keyPath: "/home/ci/.ssh/id_ed25519",
        credentialRef: "nc-key",
      },
    },
  };
}

const openConnectionEditorTab = vi.fn();
const openSettingsTab = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(toast, "loading").mockReturnValue("connecting-toast");
  vi.spyOn(toast, "dismiss").mockImplementation(() => {});
  vi.spyOn(toast, "info").mockReturnValue("info-toast");
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    addTab: vi.fn(() => "tab-new") as unknown as ReturnType<typeof useAppStore.getState>["addTab"],
    openConnectionEditorTab,
    openSettingsTab,
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function missing(reason: NamedCredentialMissing) {
  vi.mocked(resolveNamedCredential).mockResolvedValue({ secret: null, missing: reason });
}

describe("connectSavedConnection — shared credential with no secret (#9754)", () => {
  it("a deleted credential says so and offers Edit connection on the source field", async () => {
    missing({ reason: "notFound" });
    void connectSavedConnection(sharedPassword());
    await flush();

    const state = useAppStore.getState();
    expect(state.passwordPromptOpen).toBe(true);
    expect(state.passwordPromptNotice).toBe(
      "This connection uses a shared credential that no longer exists. Enter the password for this connect, then choose another source in Edit connection."
    );
    expect(state.passwordPromptAllowSave).toBe(false);
    expect(state.passwordPromptNoticeAction?.label).toBe("Edit connection");
    state.passwordPromptNoticeAction?.onSelect();
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "conn-1",
      undefined,
      expect.objectContaining({ field: "credentialRef" })
    );
  });

  it("a credential of the other kind names it", async () => {
    missing({ reason: "wrongKind", name: "Deploy key", kind: "key_passphrase" });
    void connectSavedConnection(sharedPassword());
    await flush();

    const state = useAppStore.getState();
    expect(state.passwordPromptNotice).toContain(
      "The shared credential “Deploy key” holds a key passphrase, not a password."
    );
    expect(state.passwordPromptNoticeAction?.label).toBe("Edit connection");
  });

  it("an empty credential points at Settings ▸ Passwords ▸ Shared credentials", async () => {
    missing({ reason: "empty", name: "Ops team password" });
    void connectSavedConnection(sharedPassword());
    await flush();

    const state = useAppStore.getState();
    expect(state.passwordPromptNotice).toBe(
      "The shared credential “Ops team password” has no saved password. Enter it for this connect, or set it in Settings ▸ Passwords."
    );
    expect(state.passwordPromptNoticeAction?.label).toBe("Open shared credentials");
    state.passwordPromptNoticeAction?.onSelect();
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "security",
      section: "setting-sharedCredentials",
    });
  });

  it("a key passphrase prompt says passphrase", async () => {
    missing({ reason: "empty", name: "Deploy key" });
    void connectSavedConnection(sharedKey());
    await flush();

    const state = useAppStore.getState();
    expect(state.passwordPromptKind).toBe("key_passphrase");
    expect(state.passwordPromptNotice).toContain("has no saved passphrase");
  });
});
