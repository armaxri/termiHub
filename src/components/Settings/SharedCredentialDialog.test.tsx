/**
 * SharedCredentialDialog result message (#6718): the "updated for every
 * connection" message of a rotated secret is raised once the dialog has
 * closed, so it lands in the toast stack instead of the dialog's inline status
 * line (#5830), which the close would take down unseen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { toast } from "@/components/ui";
import { byTestId, typeInto } from "@/test/dirtyDismiss";
import { recordToastCalls } from "@/test/inlineStatusProbe";
import { SharedCredentialDialog, type SharedCredentialDialogMode } from "./SharedCredentialDialog";

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

const rotateNamedCredential = vi.fn(async () => ({}));
vi.mock("@/services/namedCredentials", () => ({
  createNamedCredential: vi.fn(),
  renameNamedCredential: vi.fn(),
  rotateNamedCredential: () => rotateNamedCredential(),
  isNamedCredentialError: () => false,
}));

const ROTATE: SharedCredentialDialogMode = {
  kind: "rotate",
  credential: {
    id: "nc-1",
    name: "Bastion admin",
    kind: "password",
    createdAt: "2026-01-01T00:00:00Z",
  },
};

/** The dialog under a parent that drops it on close, as the vault list does. */
function Host() {
  const [mode, setMode] = useState<SharedCredentialDialogMode | null>(ROTATE);
  return <SharedCredentialDialog mode={mode} onClose={() => setMode(null)} />;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("SharedCredentialDialog", () => {
  it("shows a rotated secret's message as a toast after the dialog closed", async () => {
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    await act(async () => root.render(<Host />));

    typeInto("shared-credential-secret", "s3cret");
    typeInto("shared-credential-confirm", "s3cret");
    await act(async () => byTestId("shared-credential-submit")!.click());

    expect(rotateNamedCredential).toHaveBeenCalledTimes(1);
    expect(byTestId("shared-credential-submit")).toBeNull();
    expect(calls).toEqual([
      { message: '"Bastion admin" updated for every connection that uses it.', inline: false },
    ]);
  });
});
