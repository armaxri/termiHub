import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SecretField } from "./SecretField";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function input(): HTMLInputElement {
  return container.querySelector("input")!;
}

describe("SecretField (#8081)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders a visible label wired to the input", () => {
    render(<SecretField label="Backup passphrase" value="" onChange={() => {}} />);
    const label = container.querySelector("label")!;
    expect(label.textContent).toBe("Backup passphrase");
    expect(label.htmlFor).toBe(input().id);
    expect(input().id).not.toBe("");
  });

  it("never renders a placeholder", () => {
    render(<SecretField label="Password" value="" onChange={() => {}} />);
    expect(input().hasAttribute("placeholder")).toBe(false);
  });

  it("does not accept a placeholder prop", () => {
    // @ts-expect-error -- a secret field carries its meaning in the label only
    render(<SecretField label="Password" placeholder="Password" value="" onChange={() => {}} />);
    expect(input().hasAttribute("placeholder")).toBe(false);
  });

  it("is a password input with a show/hide toggle", () => {
    render(<SecretField label="Password" value="s3cret" onChange={() => {}} />);
    expect(input().type).toBe("password");
    const toggle = container.querySelector<HTMLButtonElement>(".password-input__toggle")!;
    expect(toggle.getAttribute("aria-label")).toBe("Show password");
    act(() => toggle.click());
    expect(input().type).toBe("text");
  });

  it("uses the given id and test ids", () => {
    render(
      <SecretField
        label="Master password"
        id="unlock-dialog-password"
        value=""
        onChange={() => {}}
        data-testid="unlock-dialog-input"
        fieldTestId="unlock-dialog-field"
        labelTestId="unlock-dialog-label"
      />
    );
    expect(input().id).toBe("unlock-dialog-password");
    expect(input().dataset.testid).toBe("unlock-dialog-input");
    expect(container.querySelector('[data-testid="unlock-dialog-field"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="unlock-dialog-label"]')).not.toBeNull();
  });

  it("links an error to the input and marks it invalid", () => {
    render(
      <SecretField label="Repeat passphrase" value="" onChange={() => {}} error="No match." />
    );
    const msg = container.querySelector('[role="alert"]')!;
    expect(msg.textContent).toContain("No match.");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(input().getAttribute("aria-describedby")).toContain(msg.id);
  });

  it("defaults autocomplete to off and forwards an explicit value", () => {
    render(<SecretField label="Password" value="" onChange={() => {}} />);
    expect(input().getAttribute("autocomplete")).toBe("off");
    render(
      <SecretField label="Password" value="" onChange={() => {}} autoComplete="new-password" />
    );
    expect(input().getAttribute("autocomplete")).toBe("new-password");
  });

  it("marks a required field for assistive tech without native validation", () => {
    render(<SecretField label="Password" value="" onChange={() => {}} required />);
    expect(input().getAttribute("aria-required")).toBe("true");
    expect(input().required).toBe(false);
  });
});
