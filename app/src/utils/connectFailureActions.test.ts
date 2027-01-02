import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));

import { useAppStore } from "@/store/appStore";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import type { SavedConnection } from "@/types/connection";
import {
  editConnectionForFailure,
  editSessionAsConnection,
  focusRequestForFailure,
  terminalFailureSteps,
} from "./connectFailureActions";

// #10235: a failed unsaved session (Quick connect, a Recent entry) offers
// "Edit as connection…" where a saved one offers Edit connection.

const SSH = { type: "ssh", config: { host: "db.internal", port: 22, keyPath: "~/.ssh/id_x" } };

describe("terminalFailureSteps — edit (#10235)", () => {
  it("edits a saved connection, never as a new one", () => {
    const steps = terminalFailureSteps({
      sessionType: "ssh",
      viaAgent: false,
      connectionId: "conn-1",
      config: SSH,
    });
    expect(steps.canEdit).toBe(true);
    expect(steps.editAsConnection).toBe(false);
  });

  it("offers Edit as connection for an unsaved session with a config", () => {
    const steps = terminalFailureSteps({ sessionType: "ssh", viaAgent: false, config: SSH });
    expect(steps.canEdit).toBe(false);
    expect(steps.editAsConnection).toBe(true);
  });

  it("offers neither without a config, for an agent session or a local shell", () => {
    expect(terminalFailureSteps({ sessionType: "ssh", viaAgent: false }).editAsConnection).toBe(
      false
    );
    expect(
      terminalFailureSteps({ sessionType: "ssh", viaAgent: true, config: SSH }).editAsConnection
    ).toBe(false);
    expect(
      terminalFailureSteps({
        sessionType: "local",
        viaAgent: false,
        config: { type: "local", config: { shell: "zsh" } },
      }).editAsConnection
    ).toBe(false);
  });
});

describe("editSessionAsConnection (#10235)", () => {
  const openConnectionEditorTab = vi.fn();
  beforeEach(() => {
    openConnectionEditorTab.mockReset();
    useAppStore.setState({ openConnectionEditorTab });
  });

  it("opens a new connection's editor prefilled, on the failing field", () => {
    editSessionAsConnection(
      { type: "ssh", config: { ...SSH.config, password: "secret" } },
      "key-missing"
    );
    expect(openConnectionEditorTab).toHaveBeenCalledTimes(1);
    const [id, folderId, focus, prefill] = openConnectionEditorTab.mock.calls[0];
    expect(id).toBe("new");
    expect(folderId).toBeNull();
    expect(focus.field).toBe("keyPath");
    expect(prefill).toEqual(SSH);
  });
});

// #10256: a rejected sign-in points at Password when the connection has no
// user name (a VNC server usually signs in with a password only).
describe("rejected sign-in focus (#10256)", () => {
  const openConnectionEditorTab = vi.fn();
  const VNC = { type: "vnc", config: { host: "lab-screen", port: 5900 } };
  beforeEach(() => {
    openConnectionEditorTab.mockReset();
    useAppStore.setState({ openConnectionEditorTab });
  });

  it("focuses Password without a user name, Username with one", () => {
    expect(focusRequestForFailure("auth", "vnc", VNC.config).field).toBe("password");
    expect(focusRequestForFailure("auth", "vnc", { ...VNC.config, username: "ada" }).field).toBe(
      "username"
    );
    // Nothing known about the connection: the user name, as before.
    expect(focusRequestForFailure("auth", "vnc").field).toBe("username");
  });

  it("reads an unsaved session's user name", () => {
    editSessionAsConnection(VNC, "auth");
    expect(openConnectionEditorTab.mock.calls[0][2].field).toBe("password");
  });

  it("reads the saved connection's user name", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [
        { id: "vnc-1", name: "Lab", config: VNC, folderId: null },
        {
          id: "rdp-1",
          name: "Build",
          config: { type: "rdp", config: { host: "b", username: "builder" } },
          folderId: null,
        },
      ] as SavedConnection[],
    });
    editConnectionForFailure("vnc-1", "auth", "vnc");
    editConnectionForFailure("rdp-1", "auth", "rdp");
    expect(openConnectionEditorTab.mock.calls[0][2].field).toBe("password");
    expect(openConnectionEditorTab.mock.calls[1][2].field).toBe("username");
  });
});
