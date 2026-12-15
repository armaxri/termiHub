/**
 * Docker container modes in the connection form (#6644).
 *
 * Image and Remove on exit only apply to a container the session creates, so
 * they show only in New container mode (and for a saved connection without a
 * `containerMode`, which is New mode). Image is required there, so the editor's
 * "Still needed" line names it. The schema below mirrors the Docker fields of
 * `crates/core/src/backends/docker/mod.rs`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushMacrotask } from "@/test/flushAsync";
import type { Condition, SettingsSchema } from "@/types/schema";
import { connectionStillNeeded } from "@/components/ConnectionEditor/stillNeeded";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({
  listSerialPorts: vi.fn().mockResolvedValue([]),
  listDockerContainers: vi.fn().mockResolvedValue([]),
  listAgentDockerContainers: vi.fn().mockResolvedValue({ supported: true, containers: [] }),
}));

/** `new_container_mode_only()` in the Docker backend. */
const NEW_MODE_ONLY: Condition = {
  field: "containerMode",
  equals: "existing",
  negate: true,
  allOf: [{ field: "containerMode", equals: "compose", negate: true }],
};

const DOCKER_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "container",
      label: "Container",
      fields: [
        {
          key: "containerMode",
          label: "Container",
          fieldType: {
            type: "select",
            options: [
              { value: "new", label: "New container" },
              { value: "existing", label: "Existing (running) container" },
              { value: "compose", label: "Compose service" },
            ],
          },
          required: false,
          default: "new",
        },
        {
          key: "existingContainer",
          label: "Existing container",
          fieldType: { type: "dockerContainer" },
          required: true,
          visibleWhen: { field: "containerMode", equals: "existing" },
        },
        {
          key: "composeService",
          label: "Compose service",
          fieldType: { type: "dockerContainer" },
          required: true,
          visibleWhen: { field: "containerMode", equals: "compose" },
        },
        {
          key: "image",
          label: "Image",
          fieldType: { type: "text" },
          required: true,
          visibleWhen: NEW_MODE_ONLY,
        },
        {
          key: "shell",
          label: "Shell",
          description:
            "Shell to use inside the container. Empty: bash when the container has it, else sh",
          fieldType: { type: "text" },
          required: false,
          placeholder: "Auto (bash, else sh)",
        },
        {
          key: "removeOnExit",
          label: "Remove on exit",
          fieldType: { type: "boolean" },
          required: false,
          default: true,
          visibleWhen: NEW_MODE_ONLY,
        },
      ],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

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

async function renderForm(settings: Record<string, unknown>) {
  const onValidity = vi.fn();
  await act(async () => {
    root.render(
      <ConnectionSettingsForm
        schema={DOCKER_SCHEMA}
        settings={settings}
        onChange={() => {}}
        onValidityChange={onValidity}
      />
    );
  });
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await flushMacrotask();
  });
  const last = onValidity.mock.calls[onValidity.mock.calls.length - 1];
  return { valid: last[0] as boolean, errors: last[1] as Record<string, string> };
}

function shown(key: string): boolean {
  return container.querySelector(`[data-testid="dynamic-field-${key}"]`) !== null;
}

describe("ConnectionSettingsForm — Docker container modes (#6644)", () => {
  it("New mode shows Image and Remove on exit and requires an image", async () => {
    const { valid, errors } = await renderForm({ containerMode: "new" });
    expect(shown("image")).toBe(true);
    expect(shown("removeOnExit")).toBe(true);
    expect(valid).toBe(false);
    expect(errors).toEqual({ image: "Image is required" });
    expect(connectionStillNeeded(false, errors, DOCKER_SCHEMA)).toBe("Still needed: image");
  });

  it("New mode with an image is valid", async () => {
    const { valid, errors } = await renderForm({ containerMode: "new", image: "ubuntu:22.04" });
    expect(valid).toBe(true);
    expect(errors).toEqual({});
  });

  it("a saved connection without a mode is New mode", async () => {
    const { valid, errors } = await renderForm({ image: "alpine" });
    expect(shown("image")).toBe(true);
    expect(shown("removeOnExit")).toBe(true);
    expect(valid).toBe(true);
    expect(errors).toEqual({});
  });

  it("values cleared to null on a type switch are New mode and name the image (#2467)", async () => {
    const { valid, errors } = await renderForm({
      containerMode: null,
      existingContainer: null,
      composeService: null,
      image: null,
      shell: null,
      removeOnExit: null,
    });
    expect(shown("image")).toBe(true);
    expect(shown("removeOnExit")).toBe(true);
    // Only the required image blocks; the null optional fields do not.
    expect(valid).toBe(false);
    expect(errors).toEqual({ image: "Image is required" });
  });

  it("Existing mode hides Image and Remove on exit and needs no image", async () => {
    const { valid, errors } = await renderForm({
      containerMode: "existing",
      existingContainer: "my-app",
      removeOnExit: true,
    });
    expect(shown("existingContainer")).toBe(true);
    expect(shown("image")).toBe(false);
    expect(shown("removeOnExit")).toBe(false);
    expect(container.textContent).not.toContain("Remove on exit");
    expect(valid).toBe(true);
    expect(errors).toEqual({});
  });

  it("Compose mode hides Image and Remove on exit and needs no image", async () => {
    const { valid, errors } = await renderForm({
      containerMode: "compose",
      composeService: "proj/web",
    });
    expect(shown("composeService")).toBe(true);
    expect(shown("image")).toBe(false);
    expect(shown("removeOnExit")).toBe(false);
    expect(valid).toBe(true);
    expect(errors).toEqual({});
  });

  it("the Shell placeholder says an empty field picks bash, else sh", async () => {
    await renderForm({ containerMode: "existing", existingContainer: "my-app" });
    const shell = container.querySelector<HTMLInputElement>('[data-testid="field-shell"]');
    expect(shell?.placeholder).toBe("Auto (bash, else sh)");
  });
});
