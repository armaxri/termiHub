/**
 * #10055: the remote agent's sign-in fields are the SSH connection's, built
 * from the SSH type's schema as the backend sends it — not a hand-kept copy.
 * Same words, same default (SSH key), same option order, the blank-key-path
 * hint, and Save credentials for key auth (it saves the key's passphrase).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { buildDefaults } from "@/utils/schemaDefaults";
import { builtinSshSchema } from "@/test/builtinSshType";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";
import { agentSchemaFrom, AGENT_OWN_GROUPS } from "./agentSchema";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

const SIGN_IN_GROUPS = ["connection", "authentication"];

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function render(settings: Record<string, unknown>) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionSettingsForm
          schema={agentSchemaFrom(builtinSshSchema())}
          settings={{ host: "example.com", username: "me", ...settings }}
          onChange={() => {}}
        />
      </TooltipProvider>
    );
  });
}

describe("remote agent sign-in built from the SSH schema (#10055)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("uses the SSH type's Connection and Authentication groups unchanged", () => {
    const ssh = builtinSshSchema();
    const agent = agentSchemaFrom(ssh);
    expect(agent.groups.filter((g) => SIGN_IN_GROUPS.includes(g.key))).toEqual(
      ssh.groups.filter((g) => SIGN_IN_GROUPS.includes(g.key))
    );
  });

  it("keeps only the agent's own groups after the sign-in", () => {
    const agent = agentSchemaFrom(builtinSshSchema());
    expect(agent.groups.map((g) => g.key)).toEqual([
      "connection",
      "authentication",
      ...AGENT_OWN_GROUPS.map((g) => g.key),
    ]);
  });

  it("says 'Method', defaults to SSH key and orders the options as SSH does", () => {
    const fields = agentSchemaFrom(builtinSshSchema()).groups.flatMap((g) => g.fields);
    const method = fields.find((f) => f.key === "authMethod");
    expect(method?.label).toBe("Method");
    expect(buildDefaults(agentSchemaFrom(builtinSshSchema())).authMethod).toBe("key");
    if (method?.fieldType.type !== "select") throw new Error("authMethod is not a select");
    expect(method.fieldType.options.map((o) => o.value)).toEqual([
      "key",
      "password",
      "agent",
      "keyboard-interactive",
    ]);
  });

  it("says what a blank key path does", () => {
    const fields = agentSchemaFrom(builtinSshSchema()).groups.flatMap((g) => g.fields);
    const keyPath = fields.find((f) => f.key === "keyPath");
    expect(keyPath?.placeholder).toMatch(/^Blank: /);
    expect(keyPath?.description).toBeTruthy();
  });

  it.each(["password", "key"])("shows Save credentials for %s auth", (authMethod) => {
    render({ authMethod });
    expect(query("field-savePassword")).not.toBeNull();
  });

  it.each(["agent", "keyboard-interactive"])("hides Save credentials for %s auth", (authMethod) => {
    render({ authMethod });
    expect(query("field-savePassword")).toBeNull();
  });

  it("keeps a stored agent's password method", () => {
    render({ authMethod: "password" });
    expect(query("field-password")).not.toBeNull();
    expect(query("dynamic-field-keyPath")).toBeNull();
  });

  it("shows the key path, not the password, for key auth", () => {
    render({ authMethod: "key" });
    expect(query("dynamic-field-keyPath")).not.toBeNull();
    expect(query("dynamic-field-password")).toBeNull();
  });

  it("returns the same schema object for the same SSH schema", () => {
    const ssh = builtinSshSchema();
    expect(agentSchemaFrom(ssh)).toBe(agentSchemaFrom(ssh));
  });

  it("has only the agent's own groups before the SSH type is known", () => {
    expect(agentSchemaFrom(undefined).groups.map((g) => g.key)).toEqual(
      AGENT_OWN_GROUPS.map((g) => g.key)
    );
  });
});
