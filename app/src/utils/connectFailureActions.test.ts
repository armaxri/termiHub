import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));

import { useAppStore } from "@/store/appStore";
import { editSessionAsConnection, terminalFailureSteps } from "./connectFailureActions";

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
