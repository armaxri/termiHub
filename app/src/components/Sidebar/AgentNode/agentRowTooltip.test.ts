import { describe, expect, it } from "vitest";
import type { AgentDefinitionInfo, AgentSessionInfo } from "@/services/api";
import { agentDefinitionRowTitle, agentSessionRowTitle } from "./agentRowTooltip";

function definition(overrides: Partial<AgentDefinitionInfo> = {}): AgentDefinitionInfo {
  return {
    id: "d1",
    name: "Deploy shell",
    sessionType: "shell",
    config: { shell: "bash" },
    persistent: false,
    folderId: null,
    ...overrides,
  };
}

function session(status: string, type = "shell"): AgentSessionInfo {
  return { sessionId: "s1", title: "bash", type, status, attached: false };
}

/** The raw ids the old tooltips showed in brackets (#9895). */
const RAW_ID = /\((shell|local|serial|docker|ssh|running|exited|detached)\b/;

describe("agentDefinitionRowTitle (#9895)", () => {
  it("reads like a saved connection row: name, then type and target", () => {
    expect(agentDefinitionRowTitle(definition())).toBe("Deploy shell\nLocal · Bash");
  });

  it("puts a background session on its own line", () => {
    const title = agentDefinitionRowTitle(
      definition({
        name: "UART console",
        sessionType: "serial",
        config: { port: "/dev/ttyUSB0" },
        persistent: true,
      })
    );
    expect(title).toBe("UART console\nSerial · /dev/ttyUSB0\nBackground session");
  });

  it("names a plugin type by its registry name", () => {
    const title = agentDefinitionRowTitle(
      definition({ sessionType: "plugin:acme:k8s", config: {} }),
      "Kubernetes"
    );
    expect(title).toBe("Deploy shell\nKubernetes");
  });

  it.each(["shell", "local", "serial", "docker", "ssh"])(
    "never shows the raw session type id %s",
    (sessionType) => {
      const title = agentDefinitionRowTitle(definition({ sessionType, persistent: true }));
      expect(title).not.toMatch(RAW_ID);
      expect(title).not.toMatch(/background session\)/);
    }
  );
});

describe("agentSessionRowTitle (#9895)", () => {
  it("says a running session's state word and its type", () => {
    expect(agentSessionRowTitle(session("running"), "bash", null)).toBe("bash\nRunning\nLocal");
  });

  it("uses the row's word for an exited process", () => {
    expect(agentSessionRowTitle(session("exited"), "bash", null)).toBe(
      "bash\nProcess exited\nLocal"
    );
    expect(agentSessionRowTitle(session("running"), "bash", "exited")).toBe(
      "bash\nProcess exited\nLocal"
    );
  });

  it("uses the row's word for a disconnected tab", () => {
    const title = agentSessionRowTitle(session("running", "serial"), "uart", "disconnected");
    expect(title.split("\n")).toHaveLength(3);
    expect(title.split("\n")[2]).toBe("Serial");
    expect(title).not.toMatch(/running/i);
  });

  it.each(["running", "exited", "detached"])("never shows the raw status id %s", (status) => {
    const title = agentSessionRowTitle(session(status), "bash", null);
    expect(title).not.toMatch(RAW_ID);
    expect(title.split("\n").slice(1)).not.toContain(status);
  });
});
