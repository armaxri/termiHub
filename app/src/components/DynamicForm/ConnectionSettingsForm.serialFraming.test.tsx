/**
 * The serial editor's framing (#9105): data bits, parity, stop bits and flow
 * control sit in a collapsed "Line settings" group whose header says the
 * current framing, and a saved connection's values load unchanged.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SettingsField, SettingsSchema } from "@/types/schema";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@/services/api", () => ({
  listSerialPortInfos: vi.fn().mockResolvedValue([]),
}));

/** The desktop registry's own serial schema, as the visual harness ships it. */
const BUILTIN_TYPES: { typeId: string; schema: SettingsSchema }[] = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../tests/visual/harness/builtinConnectionTypes.json"
    ),
    "utf8"
  )
);
const SERIAL_SCHEMA = BUILTIN_TYPES.find((type) => type.typeId === "serial")!.schema;

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function renderForm(
  settings: Record<string, unknown>,
  onChange: (s: Record<string, unknown>) => void = vi.fn()
) {
  act(() => {
    root.render(
      <ConnectionSettingsForm schema={SERIAL_SCHEMA} settings={settings} onChange={onChange} />
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("serial framing in a collapsed line settings group (#9105)", () => {
  it("folds the framing into one collapsed group that reads 8-N-1 by default", () => {
    renderForm({ port: "/dev/ttyUSB0", baudRate: "115200" });
    const toggle = query("form-group-lineSettings-toggle") as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(query("form-group-lineSettings-summary")?.textContent).toBe(
      "8-N-1, no flow control (the usual setting)"
    );
    // The button's name carries the summary too.
    expect(toggle.textContent).toContain("Line settings");
    const content = query("form-group-lineSettings-content") as HTMLElement;
    expect(content.hidden).toBe(true);
    for (const key of ["dataBits", "parity", "stopBits", "flowControl"]) {
      expect(content.querySelector(`[data-testid="field-${key}"]`)).toBeTruthy();
    }
    // Port and baud rate stay up front, outside the collapsed group.
    expect(content.querySelector('[data-testid="field-port"]')).toBeNull();
    expect(content.querySelector('[data-testid="field-baudRate"]')).toBeNull();
  });

  it("lists the framing in 8-N-1 order", () => {
    renderForm({ port: "/dev/ttyUSB0" });
    const content = query("form-group-lineSettings-content") as HTMLElement;
    const order = Array.from(content.querySelectorAll('[data-testid^="dynamic-field-"]')).map(
      (el) => el.getAttribute("data-testid")
    );
    expect(order).toEqual([
      "dynamic-field-dataBits",
      "dynamic-field-parity",
      "dynamic-field-stopBits",
      "dynamic-field-flowControl",
    ]);
  });

  it("loads an older saved connection unchanged and says its framing", () => {
    const onChange = vi.fn();
    // Stored configs may carry the numeric fields as JSON numbers.
    const saved = {
      port: "/dev/ttyS0",
      baudRate: 9600,
      dataBits: 7,
      stopBits: 2,
      parity: "even",
      flowControl: "hardware",
      localEcho: false,
      autoReconnect: true,
    };
    renderForm(saved, onChange);
    expect(query("form-group-lineSettings-summary")?.textContent).toBe(
      "7-E-2, hardware flow control (RTS/CTS)"
    );
    expect(query("field-parity")?.getAttribute("data-value")).toBe("even");
    expect(query("field-flowControl")?.getAttribute("data-value")).toBe("hardware");
    // Loading alone never rewrites the saved values.
    for (const call of onChange.mock.calls) {
      expect(call[0]).toMatchObject(saved);
    }
  });

  it("shows no required marker on a framing select that always holds a value", () => {
    renderForm({ port: "/dev/ttyUSB0" });
    for (const key of ["baudRate", "dataBits", "parity", "stopBits", "flowControl"]) {
      const label = query(`field-${key}-label`) as HTMLElement;
      expect(label.querySelector(".settings-form__required"), key).toBeNull();
    }
    // The port can be empty, so it keeps its marker.
    const port = query("field-port-label") as HTMLElement;
    expect(port.querySelector(".settings-form__required")).toBeTruthy();
    const portField = SERIAL_SCHEMA.groups[0].fields.find((f: SettingsField) => f.key === "port");
    expect(portField?.required).toBe(true);
  });
});
