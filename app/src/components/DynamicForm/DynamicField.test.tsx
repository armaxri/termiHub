import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { listSerialPortInfos } from "@/services/api";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { readSerialPortPaths } from "@/test/serialPortList";
import type { SettingsField } from "@/types/schema";
import { DynamicField } from "./DynamicField";
import { fieldPlatformLimitation } from "@/utils/platformFieldSupport";

// Mock Tauri dialog
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
}));

// Wrap the platform-limitation lookup so the tests can stub a limited
// field; by default it returns no limitation, like the real (empty) table.
vi.mock("@/utils/platformFieldSupport", () => ({
  fieldPlatformLimitation: vi.fn(() => null),
}));

// Mock serial port listing
vi.mock("@/services/api", () => ({
  listSerialPortInfos: vi.fn().mockResolvedValue(["/dev/ttyUSB0", "/dev/ttyS0"]),
}));

// Mock KeyPathInput to avoid heavy dependencies in unit tests
vi.mock("@/components/Settings/KeyPathInput", () => ({
  KeyPathInput: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
  }) => (
    <input
      data-testid="mock-key-path-input"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  ),
}));

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function renderField(
  field: SettingsField,
  value: unknown,
  onChange: (v: unknown) => void,
  opts: { availablePorts?: string[]; error?: string } = {}
) {
  act(() => {
    root.render(
      withTooltip(
        <DynamicField
          field={field}
          value={value}
          onChange={onChange}
          availablePorts={opts.availablePorts}
          error={opts.error}
        />
      )
    );
  });
}

function textField(key: string, opts: Partial<SettingsField> = {}): SettingsField {
  return {
    key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    fieldType: { type: "text" },
    required: false,
    ...opts,
  };
}

function passwordField(key: string, opts: Partial<SettingsField> = {}): SettingsField {
  return {
    key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    fieldType: { type: "password" },
    required: false,
    ...opts,
  };
}

describe("DynamicField", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  describe("text field", () => {
    it("renders text input with value", () => {
      renderField(textField("host"), "example.com", vi.fn());
      const input = query("field-host") as HTMLInputElement;
      expect(input).toBeTruthy();
      expect(input.value).toBe("example.com");
      expect(input.type).toBe("text");
    });

    it("calls onChange on input change", () => {
      const onChange = vi.fn();
      renderField(textField("host"), "", onChange);
      const input = query("field-host") as HTMLInputElement;
      // Use React-compatible native input simulation
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set;
      act(() => {
        nativeInputValueSetter?.call(input, "new");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(onChange).toHaveBeenCalledWith("new");
    });

    it("renders placeholder", () => {
      renderField(textField("host", { placeholder: "example.com" }), "", vi.fn());
      const input = query("field-host") as HTMLInputElement;
      expect(input.placeholder).toBe("example.com");
    });

    it("renders description as hint", () => {
      renderField(textField("host", { description: "Server address" }), "", vi.fn());
      expect(container.textContent).toContain("Server address");
    });
  });

  describe("password field", () => {
    it("renders password input", () => {
      renderField(passwordField("password"), "secret", vi.fn());
      const input = query("field-password") as HTMLInputElement;
      expect(input).toBeTruthy();
      expect(input.type).toBe("password");
      expect(input.value).toBe("secret");
    });
  });

  /** Set an input's value the React-controlled way (native setter + input event). */
  function setNumber(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  describe("number field", () => {
    const numberField: SettingsField = {
      key: "timeout",
      label: "Timeout",
      fieldType: { type: "number", min: 0, max: 300 },
      required: false,
    };

    it("renders number input with min/max", () => {
      renderField(numberField, 30, vi.fn());
      const input = query("field-timeout") as HTMLInputElement;
      expect(input.type).toBe("number");
      expect(input.min).toBe("0");
      expect(input.max).toBe("300");
      expect(input.valueAsNumber).toBe(30);
    });

    it("renders a blank box when the value is undefined (#1444)", () => {
      renderField(numberField, undefined, vi.fn());
      expect((query("field-timeout") as HTMLInputElement).value).toBe("");
    });

    it("emits a parsed number when a value is typed (#1444)", () => {
      const onChange = vi.fn();
      renderField(numberField, 30, onChange);
      setNumber(query("field-timeout") as HTMLInputElement, "120");
      expect(onChange).toHaveBeenCalledWith(120);
    });

    it("clears to undefined (not 0) when the input is emptied (#1444)", () => {
      const onChange = vi.fn();
      renderField(numberField, 30, onChange);
      setNumber(query("field-timeout") as HTMLInputElement, "");
      expect(onChange).toHaveBeenCalledWith(undefined);
    });
  });

  describe("boolean field", () => {
    it("renders checkbox with checked state", () => {
      const field: SettingsField = {
        key: "removeOnExit",
        label: "Remove on Exit",
        fieldType: { type: "boolean" },
        required: false,
      };
      renderField(field, true, vi.fn());
      const toggle = query("field-removeOnExit") as HTMLButtonElement;
      expect(toggle).toBeTruthy();
      expect(toggle.getAttribute("role")).toBe("switch");
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });

    it("renders label text", () => {
      const field: SettingsField = {
        key: "removeOnExit",
        label: "Remove on Exit",
        fieldType: { type: "boolean" },
        required: false,
      };
      renderField(field, false, vi.fn());
      expect(container.textContent).toContain("Remove on Exit");
    });

    it("falls back to schema default when value is undefined", () => {
      const field: SettingsField = {
        key: "shellIntegration",
        label: "Shell Integration",
        fieldType: { type: "boolean" },
        required: false,
        default: true,
      };
      renderField(field, undefined, vi.fn());
      const toggle = query("field-shellIntegration") as HTMLButtonElement;
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });

    it("falls back to false when value is undefined and no schema default", () => {
      const field: SettingsField = {
        key: "flag",
        label: "Flag",
        fieldType: { type: "boolean" },
        required: false,
      };
      renderField(field, undefined, vi.fn());
      const toggle = query("field-flag") as HTMLButtonElement;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
    });

    describe("help dialog (#2071 — shared Modal)", () => {
      const helpField: SettingsField = {
        key: "shellIntegration",
        label: "Shell Integration",
        fieldType: { type: "boolean" },
        required: false,
        helpText: "First paragraph.\n\nSecond paragraph.",
      };

      it("shows no help button when the field has no helpText", () => {
        renderField({ ...helpField, helpText: undefined }, false, vi.fn());
        expect(query("field-shellIntegration-help")).toBeNull();
      });

      it("opens the shared help tip in place, named after the field (#6902)", () => {
        renderField(helpField, false, vi.fn());
        const button = query("field-shellIntegration-help") as HTMLElement;
        expect(button.getAttribute("aria-label")).toBe("More about Shell Integration");
        act(() => button.click());
        // A help tip, not a modal: nothing traps focus or covers the form.
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(button.getAttribute("aria-expanded")).toBe("true");
        const help = document.querySelector('[data-testid="field-shellIntegration-help-content"]');
        expect(help?.querySelectorAll("p")).toHaveLength(2);
        expect(help?.textContent).toContain("First paragraph.");
        expect(help?.textContent).toContain("Second paragraph.");
      });

      it("closes the help tip when the button is clicked again", () => {
        renderField(helpField, false, vi.fn());
        const button = query("field-shellIntegration-help") as HTMLElement;
        act(() => button.click());
        act(() => button.click());
        expect(
          document.querySelector('[data-testid="field-shellIntegration-help-content"]')
        ).toBeNull();
      });
    });
  });

  // Extended `helpText` must surface a "?" affordance on *every* field
  // type, not only booleans. Previously non-boolean fields (number, key-value,
  // text such as SSH's Connect Timeout / Environment Variables / On-reconnect
  // Command) silently dropped their authored guidance.
  describe("help affordance on non-boolean fields", () => {
    it("shows a help button for a text field with helpText", () => {
      renderField(
        textField("onReconnectCommand", { helpText: "Runs after reconnect." }),
        "",
        vi.fn()
      );
      expect(query("field-onReconnectCommand-help")).toBeTruthy();
    });

    it("shows no help button for a text field without helpText", () => {
      renderField(textField("host"), "", vi.fn());
      expect(query("field-host-help")).toBeNull();
    });

    it("opens the help tip with the field's helpText paragraphs from a number field", () => {
      const field: SettingsField = {
        key: "connectTimeoutSecs",
        label: "Connect Timeout (s)",
        fieldType: { type: "number", min: 1, max: 300 },
        required: false,
        helpText: "First paragraph.\n\nSecond paragraph.",
      };
      renderField(field, undefined, vi.fn());
      act(() => {
        (query("field-connectTimeoutSecs-help") as HTMLElement).click();
      });
      const help = document.querySelector(
        '[data-testid="field-connectTimeoutSecs-help-content"]'
      ) as HTMLElement;
      expect(help.textContent).toContain("First paragraph.");
      expect(help.textContent).toContain("Second paragraph.");
      expect(query("field-connectTimeoutSecs-help")?.getAttribute("aria-label")).toBe(
        "More about Connect Timeout (s)"
      );
    });

    it("shows a help button for a key-value list field with helpText", () => {
      const field: SettingsField = {
        key: "env",
        label: "Environment Variables",
        fieldType: { type: "keyValueList" },
        required: false,
        helpText: "Extra env vars for the remote shell.",
      };
      renderField(field, [], vi.fn());
      expect(query("field-env-help")).toBeTruthy();
    });

    it("keeps the help button beside the label, not nested inside it", () => {
      renderField(
        textField("onReconnectCommand", { helpText: "Runs after reconnect." }),
        "",
        vi.fn()
      );
      const button = query("field-onReconnectCommand-help") as HTMLElement;
      // A <button> must never be a descendant of a <label> (invalid + a11y).
      expect(button.closest("label")).toBeNull();
    });
  });

  describe("select field", () => {
    it("renders select with options", () => {
      const field: SettingsField = {
        key: "authMethod",
        label: "Auth Method",
        fieldType: {
          type: "select",
          options: [
            { value: "key", label: "SSH Key" },
            { value: "password", label: "Password" },
          ],
        },
        required: true,
      };
      renderField(field, "key", vi.fn());
      // The Select primitive (Radix skin) exposes its value via `data-value` on
      // the trigger button and shows the selected option's label as its text.
      const trigger = query("field-authMethod") as HTMLButtonElement;
      expect(trigger.getAttribute("data-value")).toBe("key");
      expect(trigger.textContent).toContain("SSH Key");
      expect(trigger.hasAttribute("disabled")).toBe(false);
    });

    it("disables select when only one option exists", () => {
      const field: SettingsField = {
        key: "runtime",
        label: "Runtime",
        fieldType: {
          type: "select",
          options: [{ value: "docker", label: "Docker" }],
        },
        required: true,
      };
      renderField(field, "docker", vi.fn());
      const trigger = query("field-runtime") as HTMLButtonElement;
      expect(trigger.hasAttribute("disabled")).toBe(true);
      expect(trigger.getAttribute("data-value")).toBe("docker");
    });
  });

  describe("port field", () => {
    it("renders port input with 1-65535 bounds", () => {
      const field: SettingsField = {
        key: "port",
        label: "Port",
        fieldType: { type: "port" },
        required: true,
      };
      renderField(field, 22, vi.fn());
      const input = query("field-port") as HTMLInputElement;
      expect(input.type).toBe("number");
      expect(input.min).toBe("1");
      expect(input.max).toBe("65535");
      expect(input.valueAsNumber).toBe(22);
    });

    it("clears to undefined (not 0) when the input is emptied (#1444)", () => {
      const field: SettingsField = {
        key: "port",
        label: "Port",
        fieldType: { type: "port" },
        required: true,
      };
      const onChange = vi.fn();
      renderField(field, 22, onChange);
      setNumber(query("field-port") as HTMLInputElement, "");
      expect(onChange).toHaveBeenCalledWith(undefined);
    });
  });

  describe("filePath field", () => {
    it("renders text input with browse button for directory", () => {
      const field: SettingsField = {
        key: "startingDirectory",
        label: "Starting Directory",
        fieldType: { type: "filePath", kind: "directory" },
        required: false,
      };
      renderField(field, "/home/user", vi.fn());
      const input = query("field-startingDirectory") as HTMLInputElement;
      expect(input.value).toBe("/home/user");
      const browse = query("field-startingDirectory-browse")!;
      // A folder icon named by what it picks, not a bare "…" (#6342).
      expect(browse.getAttribute("aria-label")).toBe("Choose folder…");
      expect(browse.querySelector("svg")).toBeTruthy();
      expect(browse.textContent).not.toContain("…");
    });

    it("renders KeyPathInput for keyPath fields", () => {
      const field: SettingsField = {
        key: "keyPath",
        label: "Key Path",
        fieldType: { type: "filePath", kind: "file" },
        required: false,
      };
      renderField(field, "~/.ssh/id_rsa", vi.fn());
      const mockInput = query("mock-key-path-input") as HTMLInputElement;
      expect(mockInput).toBeTruthy();
      expect(mockInput.value).toBe("~/.ssh/id_rsa");
    });
  });

  describe("keyValueList field", () => {
    const kvField: SettingsField = {
      key: "envVars",
      label: "Environment Variables",
      fieldType: { type: "keyValueList" },
      required: false,
    };

    it("renders empty list with add button", () => {
      renderField(kvField, [], vi.fn());
      expect(query("field-envVars-add")).toBeTruthy();
    });

    it("renders existing key-value pairs", () => {
      const items = [{ key: "FOO", value: "bar" }];
      renderField(kvField, items, vi.fn());
      expect((query("field-envVars-key-0") as HTMLInputElement).value).toBe("FOO");
      expect((query("field-envVars-value-0") as HTMLInputElement).value).toBe("bar");
    });

    it("adds new item on click", () => {
      const onChange = vi.fn();
      renderField(kvField, [], onChange);
      act(() => {
        (query("field-envVars-add") as HTMLElement).click();
      });
      expect(onChange).toHaveBeenCalledWith([{ key: "", value: "" }]);
    });

    it("removes item on click", () => {
      const onChange = vi.fn();
      const items = [
        { key: "A", value: "1" },
        { key: "B", value: "2" },
      ];
      renderField(kvField, items, onChange);
      act(() => {
        (query("field-envVars-remove-0") as HTMLElement).click();
      });
      expect(onChange).toHaveBeenCalledWith([{ key: "B", value: "2" }]);
    });

    // #6995: the workspace editor's labelled row, validation and warnings.
    it("labels each row's name, value and remove button by its number", () => {
      renderField(
        kvField,
        [
          { key: "A", value: "1" },
          { key: "B", value: "2" },
        ],
        vi.fn()
      );
      expect(query("field-envVars-key-1")?.getAttribute("aria-label")).toBe("Variable name 2");
      expect(query("field-envVars-value-1")?.getAttribute("aria-label")).toBe("Value 2");
      expect(query("field-envVars-remove-1")?.getAttribute("aria-label")).toBe("Remove variable 2");
      expect(query("field-envVars-field-0")?.textContent).toContain("Name");
    });

    it.each([
      ["MY VAR", /letters, digits/],
      ["A=B", /letters, digits/],
      ["1X", /letters, digits/],
    ])("shows an error under the invalid name %s", (key, message) => {
      renderField(kvField, [{ key, value: "x" }], vi.fn());
      expect(query("field-envVars-error-0")?.textContent).toMatch(message);
      expect(query("field-envVars-key-0")?.getAttribute("aria-invalid")).toBe("true");
    });

    it("flags a duplicate and a value without a name", () => {
      renderField(
        kvField,
        [
          { key: "A", value: "1" },
          { key: "A", value: "2" },
          { key: "", value: "orphan" },
        ],
        vi.fn()
      );
      expect(query("field-envVars-error-0")).toBeNull();
      expect(query("field-envVars-error-1")?.textContent).toMatch(/Duplicate variable “A”/);
      expect(query("field-envVars-error-2")?.textContent).toMatch(/Enter a name/);
    });

    it("leaves a fully blank row unflagged", () => {
      renderField(kvField, [{ key: "", value: "" }], vi.fn());
      expect(query("field-envVars-error-0")).toBeNull();
    });

    it("warns on a secret-looking name and always notes plain-text storage", () => {
      renderField(kvField, [{ key: "GITHUB_TOKEN", value: "x" }], vi.fn());
      expect(query("field-envVars-field-0")?.textContent).toMatch(/looks like a secret/);
      expect(query("field-envVars-plain-text-note")?.textContent).toMatch(/plain text/);
    });

    it("renders a saved list unchanged and does not touch it on render", () => {
      const onChange = vi.fn();
      const items = [
        { key: "PATH_EXTRA", value: "/opt/bin" },
        { key: "STAGE", value: "dev" },
      ];
      renderField(kvField, items, onChange);
      expect((query("field-envVars-key-1") as HTMLInputElement).value).toBe("STAGE");
      expect((query("field-envVars-value-0") as HTMLInputElement).value).toBe("/opt/bin");
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe("serialPort field", () => {
    const serialPortField: SettingsField = {
      key: "port",
      label: "Port",
      fieldType: { type: "serialPort" },
      required: true,
    };

    /** Set an input's value the React-controlled way (native setter + input event). */
    function typeInto(input: HTMLInputElement, value: string) {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set;
      act(() => {
        setter?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    it("renders an editable text input (not a select)", async () => {
      await act(async () => {
        renderField(serialPortField, "/dev/ttyUSB0", vi.fn());
      });
      const input = query("field-port") as HTMLInputElement;
      expect(input.tagName).toBe("INPUT");
      expect(input.value).toBe("/dev/ttyUSB0");
    });

    it("offers detected ports in the list its chevron opens (#7455)", async () => {
      await act(async () => {
        renderField(serialPortField, "", vi.fn());
      });
      const optionValues = readSerialPortPaths();
      expect(optionValues).toContain("/dev/ttyUSB0");
      expect(optionValues).toContain("/dev/ttyS0");
    });

    it("accepts a typed device path that is not a detected port", async () => {
      const onChange = vi.fn();
      await act(async () => {
        renderField(serialPortField, "", onChange);
      });
      typeInto(query("field-port") as HTMLInputElement, "/tmp/termihub-serial-a");
      expect(onChange).toHaveBeenCalledWith("/tmp/termihub-serial-a");
    });

    it("clears to undefined when the input is emptied", async () => {
      const onChange = vi.fn();
      await act(async () => {
        renderField(serialPortField, "/dev/ttyUSB0", onChange);
      });
      typeInto(query("field-port") as HTMLInputElement, "");
      expect(onChange).toHaveBeenCalledWith(undefined);
    });

    it("shows a not-connected hint when the value is not a detected port", async () => {
      await act(async () => {
        renderField(serialPortField, "/dev/ttyUSB1", vi.fn());
      });
      const hint = query("field-port-disconnected");
      expect(hint).toBeTruthy();
      expect(hint?.textContent).toContain("not connected");
    });

    it("does not show the hint when the value is a detected port", async () => {
      await act(async () => {
        renderField(serialPortField, "/dev/ttyUSB0", vi.fn());
      });
      expect(query("field-port-disconnected")).toBeNull();
    });

    it("does not show the hint when the value is empty", async () => {
      await act(async () => {
        renderField(serialPortField, "", vi.fn());
      });
      expect(query("field-port-disconnected")).toBeNull();
    });

    it("calls listSerialPortInfos on mount", async () => {
      await act(async () => {
        renderField(serialPortField, "", vi.fn());
      });
      expect(listSerialPortInfos).toHaveBeenCalled();
    });

    it("uses provided availablePorts instead of calling listSerialPortInfos", async () => {
      const callCountBefore = (listSerialPortInfos as ReturnType<typeof vi.fn>).mock.calls.length;
      await act(async () => {
        renderField(serialPortField, "/dev/ttyAMA0", vi.fn(), {
          availablePorts: ["/dev/ttyAMA0", "/dev/ttyAMA1"],
        });
      });
      expect((listSerialPortInfos as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        callCountBefore
      );
      const optionValues = readSerialPortPaths();
      expect(optionValues).toContain("/dev/ttyAMA0");
      expect(optionValues).toContain("/dev/ttyAMA1");
      expect(optionValues).not.toContain("/dev/ttyUSB0");
    });

    it("shows the not-connected hint from availablePorts when value is not in the supplied list", async () => {
      await act(async () => {
        renderField(serialPortField, "/dev/ttyAMA2", vi.fn(), {
          availablePorts: ["/dev/ttyAMA0"],
        });
      });
      const hint = query("field-port-disconnected");
      expect(hint).toBeTruthy();
      expect(hint?.textContent).toContain("not connected");
    });
  });

  describe("objectList field", () => {
    const volumeField: SettingsField = {
      key: "volumes",
      label: "Volumes",
      fieldType: {
        type: "objectList",
        fields: [
          {
            key: "hostPath",
            label: "Host Path",
            fieldType: { type: "filePath", kind: "directory" },
            required: true,
          },
          {
            key: "containerPath",
            label: "Container Path",
            fieldType: { type: "text" },
            required: true,
          },
          {
            key: "readOnly",
            label: "RO",
            fieldType: { type: "boolean" },
            required: false,
            default: false,
          },
        ],
      },
      required: false,
    };

    it("renders empty list with add button", () => {
      renderField(volumeField, [], vi.fn());
      expect(query("field-volumes-add")).toBeTruthy();
    });

    it("renders existing items", () => {
      const items = [{ hostPath: "/data", containerPath: "/mnt", readOnly: true }];
      renderField(volumeField, items, vi.fn());
      expect((query("field-volumes-hostPath-0") as HTMLInputElement).value).toBe("/data");
      expect((query("field-volumes-containerPath-0") as HTMLInputElement).value).toBe("/mnt");
      // The per-row boolean is a Toggle (Radix Switch) — read `aria-checked`.
      expect(query("field-volumes-readOnly-0")?.getAttribute("aria-checked")).toBe("true");
    });

    it("adds new item with defaults", () => {
      const onChange = vi.fn();
      renderField(volumeField, [], onChange);
      act(() => {
        (query("field-volumes-add") as HTMLElement).click();
      });
      expect(onChange).toHaveBeenCalledWith([{ hostPath: "", containerPath: "", readOnly: false }]);
    });

    it("removes item on click", () => {
      const onChange = vi.fn();
      const items = [
        { hostPath: "/a", containerPath: "/b", readOnly: false },
        { hostPath: "/c", containerPath: "/d", readOnly: true },
      ];
      renderField(volumeField, items, onChange);
      act(() => {
        (query("field-volumes-remove-0") as HTMLElement).click();
      });
      expect(onChange).toHaveBeenCalledWith([
        { hostPath: "/c", containerPath: "/d", readOnly: true },
      ]);
    });
  });

  describe("error prop", () => {
    it("displays inline error message when error is provided", () => {
      renderField(textField("host"), "", vi.fn(), { error: "Host is required" });
      expect(container.textContent).toContain("Host is required");
      expect(query("field-host-error")).toBeTruthy();
    });

    it("does not render error element when error is undefined", () => {
      renderField(textField("host"), "example.com", vi.fn());
      expect(query("field-host-error")).toBeNull();
    });
  });

  describe("accessibility: labels and error association", () => {
    /**
     * `getByLabelText` equivalent for the raw-DOM harness: find a `<label>`
     * whose text contains `text`, then resolve its `htmlFor` to the control.
     * Proves the label is programmatically associated with an input.
     */
    function getByLabelText(text: string): HTMLElement {
      const label = Array.from(container.querySelectorAll("label")).find((l) =>
        l.textContent?.includes(text)
      );
      if (!label) throw new Error(`no <label> containing "${text}"`);
      const forId = label.getAttribute("for");
      const control = forId ? document.getElementById(forId) : null;
      if (!control) throw new Error(`label "${text}" is not associated with a control`);
      return control;
    }

    it("associates a real <label> with the text input (retrievable by label)", () => {
      renderField(textField("host"), "example.com", vi.fn());
      const input = getByLabelText("Host") as HTMLInputElement;
      expect(input.tagName).toBe("INPUT");
      expect(input.type).toBe("text");
      expect(input.value).toBe("example.com");
    });

    it("labels the password input", () => {
      renderField(passwordField("password"), "", vi.fn());
      const input = getByLabelText("Password") as HTMLInputElement;
      expect(input.type).toBe("password");
    });

    it("labels the number input", () => {
      const numberField: SettingsField = {
        key: "timeout",
        label: "Timeout",
        fieldType: { type: "number", min: 0, max: 300 },
        required: false,
      };
      renderField(numberField, 30, vi.fn());
      const input = getByLabelText("Timeout") as HTMLInputElement;
      expect(input.type).toBe("number");
    });

    it("marks an errored field aria-invalid and points aria-describedby at the message", () => {
      renderField(textField("host"), "", vi.fn(), { error: "Host is required" });
      const input = getByLabelText("Host");
      expect(input.getAttribute("aria-invalid")).toBe("true");

      const errorNode = query("field-host-error")!;
      expect(errorNode).toBeTruthy();
      expect(errorNode.getAttribute("role")).toBe("alert");
      expect(errorNode.textContent).toContain("Host is required");

      // aria-describedby names the error node, so focusing the field reads it.
      const describedBy = input.getAttribute("aria-describedby") ?? "";
      expect(describedBy.split(" ")).toContain(errorNode.id);
      expect(errorNode.id).toBeTruthy();
    });

    it("does not mark a valid field invalid", () => {
      renderField(textField("host"), "ok", vi.fn());
      const input = getByLabelText("Host");
      expect(input.getAttribute("aria-invalid")).toBeNull();
    });

    it("includes the description hint in aria-describedby", () => {
      renderField(textField("host", { description: "Server address" }), "ok", vi.fn());
      const input = getByLabelText("Host");
      const describedBy = input.getAttribute("aria-describedby") ?? "";
      const descNode = describedBy
        .split(" ")
        .map((id) => document.getElementById(id))
        .find((n) => n?.textContent?.includes("Server address"));
      expect(descNode).toBeTruthy();
    });
  });

  describe("required-field markers", () => {
    it("renders a required marker and aria-required for a required field", () => {
      renderField(textField("host", { required: true }), "", vi.fn());
      const input = query("field-host") as HTMLInputElement;
      expect(input.getAttribute("aria-required")).toBe("true");
      expect(container.querySelector(".settings-form__required")).toBeTruthy();
    });

    // #9105: a select with a default always holds a value, so a required
    // marker on it says nothing; one with no default can still be empty.
    it("omits the marker on a required select that always holds a value", () => {
      const select: SettingsField = {
        key: "parity",
        label: "Parity",
        fieldType: {
          type: "select",
          options: [
            { value: "none", label: "None" },
            { value: "even", label: "Even" },
          ],
        },
        required: true,
        default: "none",
      };
      renderField(select, "none", vi.fn());
      expect(container.querySelector(".settings-form__required")).toBeNull();
      renderField({ ...select, default: undefined }, "", vi.fn());
      expect(container.querySelector(".settings-form__required")).toBeTruthy();
    });

    it("omits the marker and aria-required for an optional field", () => {
      renderField(textField("host", { required: false }), "", vi.fn());
      const input = query("field-host") as HTMLInputElement;
      expect(input.getAttribute("aria-required")).toBeNull();
      expect(container.querySelector(".settings-form__required")).toBeNull();
    });
  });

  // A schema boolean whose backend feature is unavailable on the
  // current platform is disabled and annotated, so the user cannot flip a
  // control that does nothing. RDP audio output used to be the one such field
  // (Linux); the sidecar plays it on Linux too now (#6293), so it is a normal,
  // enabled toggle everywhere. The disable-and-annotate path itself is covered
  // with a stubbed limitation.
  describe("platform-unavailable boolean field", () => {
    const originalUserAgent = navigator.userAgent;

    function setUserAgent(ua: string) {
      Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
    }

    afterEach(() => {
      setUserAgent(originalUserAgent);
      vi.mocked(fieldPlatformLimitation).mockReset();
    });

    function booleanField(key: string): SettingsField {
      return {
        key,
        label: "Redirect Audio Output",
        fieldType: { type: "boolean" },
        required: false,
        default: false,
      };
    }

    it("disables a limited toggle and shows its platform note", () => {
      vi.mocked(fieldPlatformLimitation).mockImplementation((key) =>
        key === "someFeature" ? "Not available on this platform." : null
      );
      renderField(booleanField("someFeature"), false, vi.fn());
      const toggle = query("field-someFeature") as HTMLButtonElement;
      expect(toggle).toBeTruthy();
      expect(toggle.disabled).toBe(true);
      const note = query("field-someFeature-platform-note");
      expect(note).toBeTruthy();
      expect(note?.textContent).toContain("Not available on this platform.");
    });

    it("leaves the RDP audio toggle enabled with no note on Linux", async () => {
      const actual = await vi.importActual<typeof import("@/utils/platformFieldSupport")>(
        "@/utils/platformFieldSupport"
      );
      vi.mocked(fieldPlatformLimitation).mockImplementation(actual.fieldPlatformLimitation);
      setUserAgent("Mozilla/5.0 (X11; Linux x86_64) jsdom");
      renderField(booleanField("audioRedirection"), false, vi.fn());
      const toggle = query("field-audioRedirection") as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
      expect(query("field-audioRedirection-platform-note")).toBeNull();
    });

    it("leaves the RDP audio toggle enabled with no note on macOS", async () => {
      const actual = await vi.importActual<typeof import("@/utils/platformFieldSupport")>(
        "@/utils/platformFieldSupport"
      );
      vi.mocked(fieldPlatformLimitation).mockImplementation(actual.fieldPlatformLimitation);
      setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X) jsdom");
      renderField(booleanField("audioRedirection"), false, vi.fn());
      const toggle = query("field-audioRedirection") as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
      expect(query("field-audioRedirection-platform-note")).toBeNull();
    });

    it("does not annotate an unrelated boolean field on Linux", () => {
      setUserAgent("Mozilla/5.0 (X11; Linux x86_64) jsdom");
      renderField(booleanField("driveRedirection"), false, vi.fn());
      const toggle = query("field-driveRedirection") as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
      expect(query("field-driveRedirection-platform-note")).toBeNull();
    });
  });
});
