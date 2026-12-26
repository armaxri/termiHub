/**
 * Tests for ConnectionSettingsForm validity reporting (#1357).
 *
 * The form now reports overall client-side validity plus a per-field error map
 * upward via `onValidityChange`, so the ConnectionEditor can block Save on
 * invalid input rather than deferring to a connect-time backend error. Only
 * visible fields count — a required field hidden by `visibleWhen` must not block.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { flushMacrotask } from "@/test/flushAsync";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await flushMacrotask();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
        { key: "port", label: "Port", fieldType: { type: "port" }, required: true, default: 22 },
      ],
    },
  ],
};

describe("ConnectionSettingsForm — validity reporting", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("reports invalid with a per-field error when a required field is empty", async () => {
    const onValidity = vi.fn();
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ port: 22 }}
          onChange={() => {}}
          onValidityChange={onValidity}
        />
      );
    });
    await flush();

    const last = onValidity.mock.calls[onValidity.mock.calls.length - 1];
    expect(last[0]).toBe(false);
    expect(last[1]).toHaveProperty("host");
  });

  it("reports valid once all required fields are filled", async () => {
    const onValidity = vi.fn();
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ host: "example.com", port: 22 }}
          onChange={() => {}}
          onValidityChange={onValidity}
        />
      );
    });
    await flush();

    expect(onValidity.mock.calls[onValidity.mock.calls.length - 1][0]).toBe(true);
  });

  it("flips to invalid when a required field is cleared", async () => {
    const onValidity = vi.fn();
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ host: "example.com", port: 22 }}
          onChange={() => {}}
          onValidityChange={onValidity}
        />
      );
    });
    await flush();
    expect(onValidity.mock.calls[onValidity.mock.calls.length - 1][0]).toBe(true);

    const hostInput = container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!;
    await act(async () => setInputValue(hostInput, ""));
    await flush();

    expect(onValidity.mock.calls[onValidity.mock.calls.length - 1][0]).toBe(false);
  });

  it("hides hiddenFieldKeys and excludes them from validity (#3557)", async () => {
    const onValidity = vi.fn();
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ port: 22 }}
          onChange={() => {}}
          onValidityChange={onValidity}
          hiddenFieldKeys={["host"]}
          afterField={{ key: "port", node: <span data-testid="after-port">extra</span> }}
        />
      );
    });
    await flush();

    const last = onValidity.mock.calls[onValidity.mock.calls.length - 1];
    expect(last[0]).toBe(true);
    expect(container.querySelector("input[name='host'], [data-testid='field-host']")).toBeNull();
    expect(container.textContent).not.toContain("Host");
    expect(container.querySelector("[data-testid='after-port']")).not.toBeNull();
  });

  it("places before/after-field and after-group slots in order (#8890)", async () => {
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ host: "example.com", port: 22 }}
          onChange={() => {}}
          beforeField={{ key: "port", node: <span data-testid="before-port">b</span> }}
          afterField={[
            { key: "host", node: <span data-testid="after-host-1">1</span> },
            { key: "host", node: <span data-testid="after-host-2">2</span> },
          ]}
          afterGroup={[{ key: "connection", node: <div data-testid="after-connection">g</div> }]}
        />
      );
    });
    await flush();

    const ids = Array.from(container.querySelectorAll("[data-testid]"))
      .map((el) => el.getAttribute("data-testid"))
      .filter((id) =>
        [
          "dynamic-field-host",
          "after-host-1",
          "after-host-2",
          "before-port",
          "dynamic-field-port",
          "form-group-connection",
          "after-connection",
        ].includes(id ?? "")
      );
    expect(ids).toEqual([
      "form-group-connection",
      "dynamic-field-host",
      "after-host-1",
      "after-host-2",
      "before-port",
      "dynamic-field-port",
      "after-connection",
    ]);
    const group = container.querySelector("[data-testid='form-group-connection']")!;
    expect(group.contains(container.querySelector("[data-testid='before-port']"))).toBe(true);
    expect(group.contains(container.querySelector("[data-testid='after-connection']"))).toBe(false);
  });

  it("shows the cleared required field's zod error inline", async () => {
    const onValidity = vi.fn();
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={SCHEMA}
          settings={{ host: "example.com", port: 22 }}
          onChange={() => {}}
          onValidityChange={onValidity}
        />
      );
    });
    await flush();
    expect(container.querySelector('[data-testid="field-host-error"]')).toBeNull();

    const hostInput = container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!;
    await act(async () => setInputValue(hostInput, ""));
    await flush();
    // Hidden while the user is still in the field (#5909); Save is gated anyway.
    expect(container.querySelector('[data-testid="field-host-error"]')).toBeNull();
    await act(async () => {
      hostInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="field-host-error"]')?.textContent).toBe(
      "Host is required"
    );
    const last = onValidity.mock.calls[onValidity.mock.calls.length - 1];
    expect(last[0]).toBe(false);
    expect(last[1]).toEqual({ host: "Host is required" });
  });

  it("folds a nested list-item issue onto its top-level field key", async () => {
    const listSchema: SettingsSchema = {
      groups: [
        {
          key: "env",
          label: "Environment",
          fields: [
            { key: "env", label: "Env", fieldType: { type: "keyValueList" }, required: false },
          ],
        },
      ],
    };
    const onValidity = vi.fn();
    await act(async () => {
      root.render(
        <ConnectionSettingsForm
          schema={listSchema}
          settings={{ env: [{ key: "A", value: 1 }] }}
          onChange={() => {}}
          onValidityChange={onValidity}
        />
      );
    });
    await flush();

    const last = onValidity.mock.calls[onValidity.mock.calls.length - 1];
    expect(last[0]).toBe(false);
    expect(Object.keys(last[1])).toEqual(["env"]);
  });

  describe("environment variables (#6995)", () => {
    const ENV_SCHEMA: SettingsSchema = {
      groups: [
        {
          key: "environment",
          label: "Environment",
          fields: [
            {
              key: "envVars",
              label: "Environment variables",
              fieldType: { type: "keyValueList" },
              required: false,
            },
          ],
        },
      ],
    };

    async function renderEnv(
      envVars: { key: string; value: string }[],
      onValidity = vi.fn(),
      fieldNote?: { key: string; text: string }
    ) {
      await act(async () => {
        root.render(
          <ConnectionSettingsForm
            schema={ENV_SCHEMA}
            settings={{ envVars }}
            onChange={() => {}}
            onValidityChange={onValidity}
            fieldNote={fieldNote}
          />
        );
      });
      await flush();
      return onValidity.mock.calls[onValidity.mock.calls.length - 1];
    }

    it("an invalid name blocks Save under the list's own label", async () => {
      const last = await renderEnv([{ key: "MY VAR", value: "1" }]);
      expect(last[0]).toBe(false);
      expect(Object.keys(last[1])).toEqual(["envVars"]);
    });

    it("a saved valid list, and a blank added row, keep the form valid", async () => {
      const last = await renderEnv([
        { key: "STAGE", value: "dev" },
        { key: "", value: "" },
      ]);
      expect(last[0]).toBe(true);
      const key = container.querySelector<HTMLInputElement>('[data-testid="field-envVars-key-0"]');
      expect(key?.value).toBe("STAGE");
    });

    it("shows the caller's note under the list", async () => {
      await renderEnv([], vi.fn(), {
        key: "envVars",
        text: "Overrides a workspace variable of the same name.",
      });
      expect(container.querySelector('[data-testid="field-envVars-field-note"]')?.textContent).toBe(
        "Overrides a workspace variable of the same name."
      );
    });
  });
});
