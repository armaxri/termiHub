/**
 * The WSL form's Distribution on the shared detected-target picker (#9505):
 * the installed distributions with WSL's default marked, Refresh while the
 * list is populated (and once on show), "N found"; no distribution installed
 * says how to install one (#6991); a saved distribution that is gone stays
 * visible and blocks Save; an unreadable list (#8848) says why on the status
 * line and takes a typed name. The `${VAR}` note stays off a form whose
 * fields expand nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";
import { wslDetectedTarget } from "@/components/ConnectionEditor/wslDetectedTarget";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

const status = () => query("field-distribution-status");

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
            default: distros[0],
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
  onValidityChange?: (valid: boolean, errors: Record<string, string>) => void,
  /** `null`: this computer cannot re-detect (an agent's form). */
  onRefresh: (() => Promise<void>) | null = vi.fn().mockResolvedValue(undefined)
) {
  act(() => {
    root.render(
      <ConnectionSettingsForm
        schema={schema}
        settings={settings}
        onChange={() => {}}
        onValidityChange={onValidityChange}
        leadNote={<p data-testid="lead-note">note</p>}
        detectedTarget={wslDetectedTarget(onRefresh ?? undefined)}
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

describe("ConnectionSettingsForm — WSL (#6991, #9505)", () => {
  it("says how to install a distribution when none is, and keeps the field", () => {
    render(wslSchema([]), {});
    expect(status()?.getAttribute("data-state")).toBe("empty");
    expect(status()?.textContent).toBe(
      "No WSL distributions are installed. Install one with wsl --install, then refresh."
    );
    expect(status()?.querySelector("code")?.textContent).toBe("wsl --install");
    expect(query("field-distribution")).not.toBeNull();
    // The rest of the form still renders.
    expect(query("field-startingDirectory")).not.toBeNull();
  });

  it("counts the installed distributions and marks WSL's default (#9505)", () => {
    render(wslSchema(["Ubuntu-24.04", "Debian"]), { distribution: "Debian" });
    expect(status()?.getAttribute("data-state")).toBe("found");
    expect(status()?.textContent).toBe("2 distributions found");
    act(() => query("field-distribution-toggle")?.click());
    expect(query("field-distribution-chip-Ubuntu-24.04")?.textContent).toBe("default");
    expect(query("field-distribution-chip-Debian")).toBeNull();
  });

  it("rescans when shown and offers Refresh while the list is populated (#9505)", async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    render(wslSchema(["Ubuntu-24.04"]), { distribution: "Ubuntu-24.04" }, undefined, onRefresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // The show-time rescan settles before Refresh is live again.
    await act(async () => {
      await Promise.resolve();
    });
    const refresh = query("field-distribution-refresh") as HTMLButtonElement;
    expect(refresh).not.toBeNull();
    await act(async () => {
      refresh.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it("offers no Refresh where this computer cannot re-detect", () => {
    render(wslSchema([]), {}, undefined, null);
    expect(query("field-distribution-refresh")).toBeNull();
    expect(status()?.textContent).toBe(
      "No WSL distributions are installed. Install one with wsl --install."
    );
  });

  it("keeps a missing saved distribution visible and blocks Save", () => {
    const validity = vi.fn();
    render(wslSchema(["Ubuntu-24.04"]), { distribution: "Ubuntu-22.04" }, validity);
    const input = query("field-distribution") as HTMLInputElement;
    expect(input.value).toBe("Ubuntu-22.04");
    expect(input.disabled).toBe(false);
    const [valid, errors] = validity.mock.calls[validity.mock.calls.length - 1] as [
      boolean,
      Record<string, string>,
    ];
    expect(valid).toBe(false);
    expect(errors.distribution).toContain("“Ubuntu-22.04” is not available");
  });

  it("draws a missing saved distribution invalid at once, saying why (#10268)", () => {
    render(wslSchema(["Ubuntu-24.04"]), { distribution: "Ubuntu-22.04" });
    const input = query("field-distribution") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = query("field-distribution-error");
    expect(error?.textContent).toBe(
      "“Ubuntu-22.04” is not available on this computer any more. Choose another."
    );
    expect(input.getAttribute("aria-describedby")).toContain(error!.id);
    expect(query("field-distribution-unlisted")).toBeNull();
    expect(status()?.textContent).toBe("1 distribution found");
  });

  it("keeps one error line once every error is shown (#10268)", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={wslSchema(["Ubuntu-24.04"])}
          settings={{ distribution: "Ubuntu-22.04" }}
          onChange={() => {}}
          showAllErrors
          detectedTarget={wslDetectedTarget(vi.fn().mockResolvedValue(undefined))}
        />
      );
    });
    const rows = document.querySelectorAll(
      '[data-testid="dynamic-field-distribution"] .ui-field__msg'
    );
    expect(rows).toHaveLength(1);
  });

  it("names a missing saved distribution when none is installed (#10268)", () => {
    const validity = vi.fn();
    render(wslSchema([]), { distribution: "Ubuntu-24.04" }, validity);
    const input = query("field-distribution") as HTMLInputElement;
    expect(input.value).toBe("Ubuntu-24.04");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(query("field-distribution-error")?.textContent).toBe(
      "“Ubuntu-24.04” is not available on this computer any more. " +
        "No WSL distributions are installed. Install one with wsl --install, then refresh."
    );
    // The what-to-do is in the error line, not repeated as the status line.
    expect(status()).toBeNull();
    const [valid] = validity.mock.calls[validity.mock.calls.length - 1] as [boolean];
    expect(valid).toBe(false);
  });

  it("says why the list is unreadable on the status line, not as a separate notice (#8848)", () => {
    render(unreadableWslSchema(), {});
    expect(status()?.getAttribute("data-state")).toBe("unavailable");
    expect(status()?.textContent).toBe(UNREADABLE_MESSAGE);
    expect(status()?.querySelector("code")?.textContent).toBe("wsl --status");
    expect(container.textContent?.split("couldn't list your WSL").length).toBe(2);
    expect(query("field-distribution")).not.toBeNull();
    expect(query("field-distribution-refresh")).not.toBeNull();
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
