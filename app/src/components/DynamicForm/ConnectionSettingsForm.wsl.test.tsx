/**
 * The WSL form (#6991): no distribution installed shows a notice in place of
 * the empty, locked Distribution select; a saved distribution that is gone
 * stays visible and blocks Save; the `${VAR}` note stays off a form whose
 * fields expand nothing. An unreadable list (#8848) shows its own notice and
 * takes a typed distribution name.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** The WSL schema's shape: every field says it expands no `${VAR}`. */
function wslSchema(distros: string[]): SettingsSchema {
  return {
    groups: [
      {
        key: "wsl",
        label: "WSL",
        fields: [
          {
            key: "distribution",
            label: "Distribution",
            fieldType: {
              type: "select",
              options: distros.map((d) => ({ value: d, label: d })),
            },
            required: true,
            supportsEnvExpansion: false,
          },
          {
            key: "startingDirectory",
            label: "Starting directory",
            fieldType: { type: "text" },
            required: false,
            supportsEnvExpansion: false,
          },
        ],
      },
    ],
  } as SettingsSchema;
}

const UNREADABLE_MESSAGE =
  "termiHub couldn't list your WSL distributions: The service cannot be started. " +
  "Check that WSL works (run wsl --status), then refresh, or type the distribution's name.";

/** The WSL schema when the distribution list could not be read (#8848). */
function unreadableWslSchema(): SettingsSchema {
  const schema = wslSchema([]);
  schema.groups[0].fields.splice(
    0,
    1,
    {
      key: "distributionListUnreadable",
      label: "",
      description: UNREADABLE_MESSAGE,
      fieldType: { type: "notice", severity: "warning" },
      required: false,
    },
    {
      key: "distribution",
      label: "Distribution",
      fieldType: { type: "text" },
      required: true,
      placeholder: "e.g. Ubuntu",
      supportsEnvExpansion: false,
    }
  );
  return schema;
}

function render(
  schema: SettingsSchema,
  settings: Record<string, unknown>,
  onValidityChange?: (valid: boolean, errors: Record<string, string>) => void
) {
  act(() => {
    root.render(
      <ConnectionSettingsForm
        schema={schema}
        settings={settings}
        onChange={() => {}}
        onValidityChange={onValidityChange}
        leadNote={<p data-testid="lead-note">note</p>}
        emptySelectNotice={{
          key: "distribution",
          node: <p data-testid="no-distros">No WSL distributions are installed.</p>,
        }}
        noticeOverride={{
          key: "distributionListUnreadable",
          render: (message) => <p data-testid="list-unreadable">{message}</p>,
        }}
      />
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

describe("ConnectionSettingsForm — WSL (#6991)", () => {
  it("shows the notice in place of an empty Distribution select", () => {
    render(wslSchema([]), {});
    expect(query("no-distros")).not.toBeNull();
    expect(query("field-distribution")).toBeNull();
    // The rest of the form still renders.
    expect(query("field-startingDirectory")).not.toBeNull();
  });

  it("shows the select, not the notice, when distributions are installed", () => {
    render(wslSchema(["Ubuntu-24.04"]), { distribution: "Ubuntu-24.04" });
    expect(query("no-distros")).toBeNull();
    expect(query("field-distribution")).not.toBeNull();
  });

  it("keeps a missing saved distribution visible and blocks Save", () => {
    const validity = vi.fn();
    render(wslSchema(["Ubuntu-24.04"]), { distribution: "Ubuntu-22.04" }, validity);
    const trigger = query("field-distribution") as HTMLButtonElement;
    expect(trigger.textContent).toContain("Ubuntu-22.04 (not found)");
    expect(trigger.hasAttribute("disabled")).toBe(false);
    const [valid, errors] = validity.mock.calls[validity.mock.calls.length - 1] as [
      boolean,
      Record<string, string>,
    ];
    expect(valid).toBe(false);
    expect(errors.distribution).toContain("“Ubuntu-22.04” is not available");
  });

  it("shows the unreadable notice with its reason, not the none-installed one (#8848)", () => {
    render(unreadableWslSchema(), {});
    expect(query("list-unreadable")!.textContent).toBe(UNREADABLE_MESSAGE);
    expect(query("no-distros")).toBeNull();
    expect(query("field-distribution")).not.toBeNull();
  });

  it("accepts a typed distribution name when the list is unreadable (#8848)", async () => {
    const validity = vi.fn();
    render(unreadableWslSchema(), { distribution: "Ubuntu" }, validity);
    await act(async () => {
      await Promise.resolve();
    });
    const input = query("field-distribution") as HTMLInputElement;
    expect(input.value).toBe("Ubuntu");
    const [valid] = validity.mock.calls[validity.mock.calls.length - 1] as [boolean];
    expect(valid).toBe(true);
  });

  it("still requires a name when the list is unreadable (#8848)", async () => {
    const validity = vi.fn();
    render(unreadableWslSchema(), {}, validity);
    await act(async () => {
      await Promise.resolve();
    });
    const [valid] = validity.mock.calls[validity.mock.calls.length - 1] as [boolean];
    expect(valid).toBe(false);
  });

  it("shows no ${VAR} note when no field expands variables", () => {
    render(wslSchema(["Ubuntu-24.04"]), { distribution: "Ubuntu-24.04" });
    expect(query("lead-note")).toBeNull();
  });

  it("still shows the note for a schema that does not mark expansion at all", () => {
    const schema = wslSchema(["Ubuntu-24.04"]);
    for (const field of schema.groups[0].fields) delete field.supportsEnvExpansion;
    render(schema, { distribution: "Ubuntu-24.04" });
    expect(query("lead-note")).not.toBeNull();
  });
});
