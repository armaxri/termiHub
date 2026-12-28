/**
 * New shared credential dialog (#9756): name errors sit on the Name field,
 * a taken name is told while typing, Create stays off with a reason line in
 * the footer until the form can be created, and the Kind label names its
 * control.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import { SharedCredentialDialog, type SharedCredentialDialogMode } from "./SharedCredentialDialog";

const createNamedCredential = vi.fn();
const rotateNamedCredential = vi.fn();
vi.mock("@/services/namedCredentials", async () => {
  const actual = await vi.importActual<typeof import("@/services/namedCredentials")>(
    "@/services/namedCredentials"
  );
  return {
    ...actual,
    createNamedCredential: (...args: unknown[]) => createNamedCredential(...args),
    rotateNamedCredential: (...args: unknown[]) => rotateNamedCredential(...args),
  };
});

const DEPLOY: NamedCredentialEntry = {
  credential: { id: "nc-2", name: "Deploy key", kind: "key_passphrase", createdAt: "t" },
  usages: [],
};

const CREATE: SharedCredentialDialogMode = { kind: "create" };
const ROTATE: SharedCredentialDialogMode = { kind: "rotate", credential: DEPLOY.credential };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  createNamedCredential.mockReset();
  rotateNamedCredential.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(mode: SharedCredentialDialogMode, entries = [DEPLOY]) {
  await act(async () =>
    root.render(<SharedCredentialDialog mode={mode} entries={entries} onClose={vi.fn()} />)
  );
}

const submit = () => byTestId("shared-credential-submit") as HTMLButtonElement;
const reason = () => byTestId("shared-credential-submit-reason");
const nameField = () => byTestId("shared-credential-name")!.closest(".ui-field")!;

/** Whether Create is off with the footer reason as its description. */
function offWithReason(): boolean {
  const line = reason();
  return (
    submit().getAttribute("aria-disabled") === "true" &&
    line !== null &&
    (submit().getAttribute("aria-describedby") ?? "").split(" ").includes(line.id)
  );
}

describe("SharedCredentialDialog create (#9756)", () => {
  it("keeps Create off with a reason until a name is entered", async () => {
    await render(CREATE);
    expect(offWithReason()).toBe(true);
    expect(reason()?.textContent).toBe("Enter a name.");
    // Nothing typed yet: no error on the field, only the footer line.
    expect(nameField().querySelector('[role="alert"]')).toBeNull();
  });

  it("tells a taken name under Name while typing, before any submit", async () => {
    await render(CREATE);
    typeInto("shared-credential-name", "deploy KEY");
    const error = byTestId("shared-credential-name-error");
    expect(error?.textContent).toBe("A shared credential named “deploy KEY” already exists.");
    expect(nameField().contains(error)).toBe(true);
    expect(byTestId("shared-credential-name")!.getAttribute("aria-invalid")).toBe("true");
    expect(offWithReason()).toBe(true);
    expect(reason()?.textContent).toBe("Choose a name no other shared credential has.");
    // Not repeated under the secret.
    expect(byTestId("shared-credential-error")).toBeNull();
  });

  it("says 'Enter a name.' on the Name field once a typed name is cleared", async () => {
    await render(CREATE);
    typeInto("shared-credential-name", "Ops");
    typeInto("shared-credential-name", "  ");
    expect(byTestId("shared-credential-name-error")?.textContent).toBe("Enter a name.");
    expect(byTestId("shared-credential-error")).toBeNull();
  });

  it("asks for the secret, then its confirmation, in the reason line", async () => {
    await render(CREATE);
    typeInto("shared-credential-name", "Ops");
    expect(reason()?.textContent).toBe("Enter a password.");
    typeInto("shared-credential-secret", "s3cret");
    expect(reason()?.textContent).toBe("Type the password again to confirm it.");
    typeInto("shared-credential-confirm", "s3cret");
    expect(reason()).toBeNull();
    expect(submit().getAttribute("aria-disabled")).toBeNull();
  });

  it("does not create while Create is off", async () => {
    await render(CREATE);
    await act(async () => submit().click());
    expect(createNamedCredential).not.toHaveBeenCalled();
  });

  it("puts a backend name clash on the Name field, not under the secret", async () => {
    createNamedCredential.mockRejectedValue({
      kind: "invalid",
      message: "A shared credential named “Ops” already exists.",
    });
    await render(CREATE, []);
    typeInto("shared-credential-name", "Ops");
    typeInto("shared-credential-secret", "s3cret");
    typeInto("shared-credential-confirm", "s3cret");
    await act(async () => submit().click());
    expect(createNamedCredential).toHaveBeenCalledWith("Ops", "password", "s3cret");
    expect(byTestId("shared-credential-name-error")?.textContent).toBe(
      "A shared credential named “Ops” already exists."
    );
    expect(byTestId("shared-credential-error")).toBeNull();
    // A new name clears it.
    typeInto("shared-credential-name", "Ops 2");
    expect(byTestId("shared-credential-name-error")).toBeNull();
  });

  it("keeps other backend failures under the secret", async () => {
    createNamedCredential.mockRejectedValue({ kind: "other", message: "Disk full" });
    await render(CREATE, []);
    typeInto("shared-credential-name", "Ops");
    typeInto("shared-credential-secret", "s3cret");
    typeInto("shared-credential-confirm", "s3cret");
    await act(async () => submit().click());
    expect(byTestId("shared-credential-error")?.textContent).toBe("Disk full");
    expect(byTestId("shared-credential-name-error")).toBeNull();
  });

  it("ties the Kind label to its control", async () => {
    await render(CREATE);
    const kind = byTestId("shared-credential-kind")!;
    expect(kind.id).not.toBe("");
    const label = document.querySelector(`label[for="${kind.id}"]`);
    expect(label?.textContent).toContain("Kind");
  });
});

describe("SharedCredentialDialog rotate (#9756)", () => {
  it("keeps Save off with a reason until the new secret is typed twice", async () => {
    await render(ROTATE);
    expect(offWithReason()).toBe(true);
    expect(reason()?.textContent).toBe("Enter a passphrase.");
    typeInto("shared-credential-secret", "n3w");
    expect(reason()?.textContent).toBe("Type the passphrase again to confirm it.");
    typeInto("shared-credential-confirm", "n3w");
    expect(reason()).toBeNull();
  });
});
