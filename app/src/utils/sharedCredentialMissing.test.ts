import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { sharedCredentialMissingNotice } from "./sharedCredentialMissing";

describe("sharedCredentialMissingNotice (#9754)", () => {
  const openConnectionEditorTab = vi.fn();
  const openSettingsTab = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ openConnectionEditorTab, openSettingsTab });
  });

  it("a deleted credential names the cause and offers Edit connection on the source field", () => {
    const { notice, action } = sharedCredentialMissingNotice({ reason: "notFound" }, "password", {
      kind: "connection",
      id: "conn-1",
    });

    expect(notice).toBe(
      "This connection uses a shared credential that no longer exists. Enter the password for this connect, then choose another source in Edit connection."
    );
    expect(action.label).toBe("Edit connection");
    action.onSelect();
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "conn-1",
      undefined,
      expect.objectContaining({ field: "credentialRef" })
    );
  });

  it("a credential of the other kind names it and what it holds", () => {
    const { notice, action } = sharedCredentialMissingNotice(
      { reason: "wrongKind", name: "Deploy key", kind: "key_passphrase" },
      "password",
      { kind: "connection", id: "conn-1" }
    );

    expect(notice).toBe(
      "The shared credential “Deploy key” holds a key passphrase, not a password. Enter the password for this connect, then choose another source in Edit connection."
    );
    expect(action.label).toBe("Edit connection");
  });

  it("an empty credential points at Settings ▸ Passwords ▸ Shared credentials", () => {
    const { notice, action } = sharedCredentialMissingNotice(
      { reason: "empty", name: "Ops team password" },
      "password",
      { kind: "connection", id: "conn-1" }
    );

    expect(notice).toBe(
      "The shared credential “Ops team password” has no saved password. Enter it for this connect, or set it in Settings ▸ Passwords."
    );
    expect(action.label).toBe("Open shared credentials");
    action.onSelect();
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "security",
      section: "setting-sharedCredentials",
    });
    expect(openConnectionEditorTab).not.toHaveBeenCalled();
  });

  it("a key passphrase says passphrase", () => {
    const { notice } = sharedCredentialMissingNotice(
      { reason: "empty", name: "Key" },
      "key_passphrase",
      { kind: "connection", id: "conn-1" }
    );

    expect(notice).toContain("has no saved passphrase");
  });

  it("a remote agent is named as one and offers Edit remote agent", () => {
    const { notice, action } = sharedCredentialMissingNotice({ reason: "notFound" }, "password", {
      kind: "agent",
      id: "agent-1",
    });

    expect(notice).toBe(
      "This remote agent uses a shared credential that no longer exists. Enter the password for this connect, then choose another source in Edit remote agent."
    );
    expect(action.label).toBe("Edit remote agent");
    action.onSelect();
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "agent-1",
      undefined,
      expect.objectContaining({ field: "credentialRef" })
    );
  });
});
